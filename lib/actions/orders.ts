"use server";

/**
 * 訂單相關 Server Actions
 *
 * 時區策略說明：
 * - 所有時間使用 JavaScript Date 對象（內部為 UTC 時間戳）
 * - 數據庫字段為 timestamp with time zone，PostgreSQL 自動以 UTC 存儲
 * - 過期判斷使用數據庫 NOW() 函數，確保與存儲時間一致
 * - 前端顯示時瀏覽器自動轉換為用戶本地時區
 */

import { db, orders, cards, products } from "@/lib/db";
import { eq, and, sql, desc, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { headers } from "next/headers";
import { createOrderSchema, type CreateOrderInput } from "@/lib/validations/order";
import { 
  initializeCheckout,
  refundOrder,
  type RefundMode,
  type ClientRefundParams 
} from "@/lib/payment/credit";
import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { requireAdmin } from "@/lib/auth-utils";
import { getExpireTime } from "@/lib/time";
import { getSystemSettings } from "@/lib/actions/system-settings";
import { logger, getRequestIdFromHeaders } from "@/lib/logger";

/**
 * 從請求頭自動獲取網站 URL
 */
async function getSiteUrl(): Promise<string> {
  const headersList = await headers();
  const host = headersList.get("host") || "localhost:3000";
  const protocol = headersList.get("x-forwarded-proto") || "http";
  return `${protocol}://${host}`;
}

// 生成訂單號: 時間戳 + 隨機字符
function generateOrderNo(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = nanoid(6).toUpperCase();
  return `CR${timestamp}${random}`; // 改為 CR 前綴代表 Credit
}

export interface CreateOrderResult {
  success: boolean;
  message: string;
  orderNo?: string;
  checkoutUrl?: string; // 新增 checkoutUrl 字段
}

/**
 * 創建訂單
 * 1. 驗證登入狀態
 * 2. 驗證輸入
 * 3. 檢查庫存
 * 4. 創建訂單並鎖定卡密（使用事務）
 * 5. 調用 Credit 平台 API 獲取 checkoutUrl
 * 
 * 僅登入用戶可下單
 */
export async function createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
  const requestId = await getRequestIdFromHeaders();
  const log = logger.child({ requestId, action: "createOrder" });

  // 1. 驗證登入狀態
  const session = await auth();
  const user = session?.user as { id?: string; provider?: string } | undefined;

  if (!user?.id || user.provider !== "oidc") {
    log.warn("未登入用戶嘗試創建訂單");
    return {
      success: false,
      message: "請先登入後再下單",
    };
  }

  // 2. 驗證輸入
  const validationResult = createOrderSchema.safeParse(input);
  if (!validationResult.success) {
    log.warn({ issues: validationResult.error.issues }, "創建訂單參數校驗失敗");
    return {
      success: false,
      message: validationResult.error.issues[0].message,
    };
  }

  const { productId, quantity, paymentMethod } = validationResult.data;

  try {
    log.info({ userId: user.id, productId, quantity, paymentMethod }, "開始創建訂單");

    // 2.1 釋放過期訂單，確保庫存準確（懶加載策略）
    await releaseExpiredOrders();
    
    // 2.2 獲取商品信息
    const product = await db.query.products.findFirst({
      where: and(eq(products.id, productId), eq(products.isActive, true)),
    });

    if (!product) {
      return { success: false, message: "商品不存在或已下架" };
    }

    // 驗證購買數量限制
    if (quantity < product.minQuantity || quantity > product.maxQuantity) {
      return {
        success: false,
        message: `購買數量需在 ${product.minQuantity} - ${product.maxQuantity} 之間`,
      };
    }

    const { orderExpireMinutes } = await getSystemSettings();

    // 3. 使用事務處理訂單創建和卡密鎖定
    const result = await db.transaction(async (tx) => {
      // 3.1 查詢可用庫存（使用 FOR UPDATE 鎖定行）
      const availableCards = await tx
        .select({ id: cards.id })
        .from(cards)
        .where(and(eq(cards.productId, productId), eq(cards.status, "available")))
        .limit(quantity)
        .for("update");

      if (availableCards.length < quantity) {
        throw new Error(`庫存不足，當前僅剩 ${availableCards.length} 件`);
      }

      const cardIds = availableCards.map((c) => c.id);
      const orderNo = generateOrderNo();
      const totalAmount = parseFloat(product.price) * quantity;
      // 計算訂單過期時間（UTC 時間戳，存入數據庫時自動轉換）
      const expiredAt = getExpireTime(orderExpireMinutes);

      // 3.2 創建訂單
      const [newOrder] = await tx
        .insert(orders)
        .values({
          orderNo,
          productId,
          productName: product.name,
          productPrice: product.price,
          quantity,
          totalAmount: totalAmount.toFixed(2),
          paymentMethod,
          userId: user.id,
          expiredAt,
        })
        .returning();

      // 3.3 鎖定卡密
      await tx
        .update(cards)
        .set({
          status: "locked",
          orderId: newOrder.id,
          lockedAt: new Date(),
        })
        .where(
          and(
            eq(cards.productId, productId),
            eq(cards.status, "available"),
            inArray(cards.id, cardIds)
          )
        );

      return { order: newOrder, totalAmount };
    });

    // 4. 刷新頁面緩存，確保庫存顯示準確
    revalidatePath("/");
    revalidatePath(`/product/${product.slug}`);

    // 5. 調用 Credit 平台 API（如果是 credit 支付）
    let checkoutUrl: string | undefined;
    if (paymentMethod === "credit") {
      try {
        const siteUrl = await getSiteUrl();
        const checkoutResult = await initializeCheckout(
          Math.round(result.totalAmount * 100), // 轉換為分（最小單位）
          result.order.orderNo,
          product.name,
          `${siteUrl}/order/result?orderNo=${result.order.orderNo}`
        );

        if (checkoutResult.success && checkoutResult.checkoutUrl) {
          checkoutUrl = checkoutResult.checkoutUrl;
        } else {
          // 支付 API 調用失敗，但訂單已創建
          log.error(
            { err: checkoutResult.error, orderNo: result.order.orderNo, userId: user.id },
            "Credit 平台支付初始化失敗（訂單已創建）"
          );
          return {
            success: true,
            message: "訂單創建成功，但支付頁面生成失敗，請稍後重試支付",
            orderNo: result.order.orderNo,
          };
        }
      } catch (error) {
        // 支付接口調用失敗，但訂單已創建
        log.error(
          { err: error, orderNo: result.order.orderNo, userId: user.id },
          "創建支付鏈接失敗（訂單已創建）"
        );
        return {
          success: true,
          message: "訂單創建成功，但支付鏈接生成失敗，請稍後重試支付",
          orderNo: result.order.orderNo,
        };
      }
    }

    log.info(
      {
        orderNo: result.order.orderNo,
        userId: user.id,
        productId,
        quantity,
        totalAmount: result.totalAmount,
        paymentMethod,
      },
      "訂單創建成功"
    );

    return {
      success: true,
      message: "訂單創建成功",
      orderNo: result.order.orderNo,
      checkoutUrl,
    };
  } catch (error) {
    log.error(
      { err: error, userId: user.id, productId, quantity, paymentMethod },
      "創建訂單失敗"
    );
    return {
      success: false,
      message: error instanceof Error ? error.message : "創建訂單失敗，請稍後重試",
    };
  }
}

/**
 * 處理支付成功回調
 * 1. 更新訂單狀態
 * 2. 更新卡密狀態為已售出
 * 3. 更新商品銷量
 */
export async function handlePaymentSuccess(
  orderNo: string,
  tradeNo: string
): Promise<boolean> {
  try {
    const log = logger.child({ action: "handlePaymentSuccess", orderNo, tradeNo });
    let productSlug: string | null = null;

    await db.transaction(async (tx) => {
      // 1. 獲取並更新訂單
      const [order] = await tx
        .update(orders)
        .set({
          status: "completed",
          tradeNo,
          paidAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(orders.orderNo, orderNo), eq(orders.status, "pending")))
        .returning();

      if (!order) {
        throw new Error("訂單不存在或已處理");
      }

      // 2. 更新卡密狀態為已售出
      await tx
        .update(cards)
        .set({
          status: "sold",
          soldAt: new Date(),
        })
        .where(eq(cards.orderId, order.id));

      // 3. 更新商品銷量
      if (order.productId) {
        await tx
          .update(products)
          .set({
            salesCount: sql`${products.salesCount} + ${order.quantity}`,
            updatedAt: new Date(),
          })
          .where(eq(products.id, order.productId));

        // 獲取商品 slug 用於刷新緩存
        const product = await tx.query.products.findFirst({
          where: eq(products.id, order.productId),
          columns: { slug: true },
        });
        productSlug = product?.slug || null;
      }
    });

    // 刷新頁面緩存
    revalidatePath("/admin/orders");
    revalidatePath("/admin");
    revalidatePath("/");
    if (productSlug) {
      revalidatePath(`/product/${productSlug}`);
    }
    log.info("支付成功回調處理完成");
    return true;
  } catch (error) {
    logger.error({ err: error, action: "handlePaymentSuccess", orderNo, tradeNo }, "處理支付成功回調失敗");
    return false;
  }
}

/**
 * 释放过期订单的锁定卡密
 * 采用懒加载策略：在关键操作时自动调用
 *
 * 时区一致性说明：
 * - 订单创建时 expiredAt 使用 JavaScript Date（UTC 时间戳）
 * - PostgreSQL 存储为 timestamp with time zone（内部 UTC）
 * - 过期检查使用数据库 NOW() 函数（与存储时区一致）
 * - 这确保了无论服务器部署在哪个时区，过期判断都是准确的
 */
export async function releaseExpiredOrders(): Promise<number> {
  try {
    const result = await db.transaction(async (tx) => {
      // 1. 找出所有过期的待支付订单
      // 使用数据库 NOW() 确保与 expiredAt 时区一致
      const expiredOrders = await tx
        .update(orders)
        .set({
          status: "expired",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(orders.status, "pending"),
            sql`${orders.expiredAt} < NOW()`
          )
        )
        .returning({ id: orders.id });

      if (expiredOrders.length === 0) {
        return 0;
      }

      // 2. 释放这些订单锁定的卡密
      const orderIds = expiredOrders.map((o) => o.id);
      await tx
        .update(cards)
        .set({
          status: "available",
          orderId: null,
          lockedAt: null,
        })
        .where(
          and(
            eq(cards.status, "locked"),
            inArray(cards.orderId, orderIds)
          )
        );

      return expiredOrders.length;
    });

    // 刷新页面缓存
    if (result > 0) {
      revalidatePath("/admin/orders");
      revalidatePath("/");
      logger.info({ action: "releaseExpiredOrders", expiredOrders: result }, "释放过期订单完成");
    }
    return result;
  } catch (error) {
    logger.error({ err: error, action: "releaseExpiredOrders" }, "释放过期订单失败");
    return 0;
  }
}

/**
 * 管理员手动完成订单
 */
export async function adminCompleteOrder(
  orderId: string,
  adminRemark?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, message: "需要管理员权限" };
  }

  try {
    let productSlug: string | null = null;

    await db.transaction(async (tx) => {
      // 1. 更新订单状态
      const [order] = await tx
        .update(orders)
        .set({
          status: "completed",
          paidAt: new Date(),
          adminRemark,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderId))
        .returning();

      if (!order) {
        throw new Error("订单不存在");
      }

      // 2. 更新卡密状态
      await tx
        .update(cards)
        .set({
          status: "sold",
          soldAt: new Date(),
        })
        .where(eq(cards.orderId, order.id));

      // 3. 更新销量
      if (order.productId) {
        await tx
          .update(products)
          .set({
            salesCount: sql`${products.salesCount} + ${order.quantity}`,
            updatedAt: new Date(),
          })
          .where(eq(products.id, order.productId));

        // 获取商品 slug 用于刷新缓存
        const product = await tx.query.products.findFirst({
          where: eq(products.id, order.productId),
          columns: { slug: true },
        });
        productSlug = product?.slug || null;
      }
    });

    // 刷新页面缓存
    revalidatePath("/admin/orders");
    revalidatePath("/admin");
    revalidatePath("/");
    if (productSlug) {
      revalidatePath(`/product/${productSlug}`);
    }
    return { success: true, message: "订单已完成" };
  } catch (error) {
    console.error("手动完成订单失败:", error);
    return {
      success: false,
      message: error instanceof Error ? error.message : "操作失败",
    };
  }
}

/**
 * 獲取當前登入用戶的歷史訂單
 */
export async function getUserOrders() {
  try {
    const session = await auth();
    const user = session?.user as { id?: string; provider?: string } | undefined;

    if (!user?.id || user.provider !== "oidc") {
      return { success: false, message: "請先登入", data: [] };
    }

    const userOrders = await db.query.orders.findMany({
      where: eq(orders.userId, user.id),
      with: {
        cards: {
          columns: {
            id: true,
            content: true,
            status: true,
          },
        },
      },
      orderBy: [desc(orders.createdAt)],
    });

    const ordersWithCards = userOrders.map((order) => {
      // 僅當訂單已完成時才顯示卡密
      const cardsToShow =
        order.status === "completed" || order.status === "paid"
          ? order.cards.filter((c) => c.status === "sold")
          : [];

      return {
        orderNo: order.orderNo,
        productName: order.productName,
        quantity: order.quantity,
        totalAmount: order.totalAmount,
        status: order.status,
        paymentMethod: order.paymentMethod,
        createdAt: order.createdAt,
        paidAt: order.paidAt,
        cards: cardsToShow.map((c) => c.content),
      };
    });

    return {
      success: true,
      data: ordersWithCards,
    };
  } catch (error) {
    console.error("獲取用戶訂單失敗:", error);
    return {
      success: false,
      message: "獲取訂單失敗，請稍後重試",
      data: [],
    };
  }
}
    };
  }
}

/**
 * 根据订单号获取订单详情（需验证用户身份）
 */
export async function getOrderByNo(orderNo: string) {
  try {
    const session = await auth();
    const user = session?.user as { id?: string; provider?: string } | undefined;

    if (!user?.id || user.provider !== "oidc") {
      return { success: false, message: "请先登入" };
    }

    const order = await db.query.orders.findFirst({
      where: and(
        eq(orders.orderNo, orderNo),
        eq(orders.userId, user.id)
      ),
      with: {
        cards: {
          columns: {
            id: true,
            content: true,
            status: true,
          },
        },
      },
    });

    if (!order) {
      return { success: false, message: "订单不存在或无权访问" };
    }

    // 仅当订单已完成时才显示卡密
    const cardsToShow =
      order.status === "completed" || order.status === "paid"
        ? order.cards.filter((c) => c.status === "sold")
        : [];

    return {
      success: true,
      data: {
        orderNo: order.orderNo,
        productName: order.productName,
        quantity: order.quantity,
        totalAmount: order.totalAmount,
        status: order.status,
        paymentMethod: order.paymentMethod,
        createdAt: order.createdAt,
        paidAt: order.paidAt,
        cards: cardsToShow.map((c) => c.content),
      },
    };
  } catch (error) {
    console.error("获取订单详情失败:", error);
    return {
      success: false,
      message: "获取订单失败，请稍后重试",
    };
  }
}

/**
 * 用户申请退款
 * 仅已完成的订单可以申请退款
 * 需要配置 餘額_PROXY_URL 才能使用退款功能
 */
export async function requestRefund(
  orderNo: string,
  reason: string
): Promise<{ success: boolean; message: string }> {
  const requestId = await getRequestIdFromHeaders();
  const log = logger.child({ requestId, action: "requestRefund", orderNo });

  // 检查退款功能是否启用
  if (!isRefundEnabled()) {
    return { success: false, message: "退款功能未启用" };
  }

  try {
    const session = await auth();
    const user = session?.user as { id?: string; provider?: string } | undefined;

    if (!user?.id || user.provider !== "oidc") {
      log.warn("未登入用户尝试申请退款");
      return { success: false, message: "请先登入" };
    }

    if (!reason || reason.trim().length < 5) {
      log.warn({ userId: user.id }, "退款原因校验失败");
      return { success: false, message: "请填写退款原因（至少5个字符）" };
    }

    // 查找订单并验证所有权
    const order = await db.query.orders.findFirst({
      where: and(
        eq(orders.orderNo, orderNo),
        eq(orders.userId, user.id)
      ),
    });

    if (!order) {
      log.warn({ userId: user.id }, "申请退款订单不存在或无权访问");
      return { success: false, message: "订单不存在或无权访问" };
    }

    // 检查订单状态
    if (order.status !== "completed") {
      log.warn({ userId: user.id, status: order.status }, "订单状态不允许申请退款");
      return { success: false, message: "仅已完成的订单可以申请退款" };
    }

    // 更新订单状态为退款审核中
    await db
      .update(orders)
      .set({
        status: "refund_pending",
        refundReason: reason.trim(),
        refundRequestedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, order.id));

    revalidatePath("/order/my");
    revalidatePath("/admin/orders");

    log.info({ userId: user.id, orderId: order.id }, "退款申请已提交");
    return { success: true, message: "退款申请已提交，请等待审核" };
  } catch (error) {
    log.error({ err: error }, "申请退款失败");
    return {
      success: false,
      message: error instanceof Error ? error.message : "申请退款失败，请稍后重试",
    };
  }
}

/**
 * 管理员审批退款 - 通过
 * 调用 餘額 退款接口完成退款
 * 需要配置 餘額_PROXY_URL 才能使用退款功能
 */
export async function approveRefund(
  orderId: string,
  adminRemark?: string
): Promise<{ success: boolean; message: string }> {
  // 检查退款功能是否启用
  if (!isRefundEnabled()) {
    return { success: false, message: "退款功能未启用，请配置 餘額_PROXY_URL" };
  }

  try {
    await requireAdmin();
  } catch {
    return { success: false, message: "需要管理员权限" };
  }

  try {
    const requestId = await getRequestIdFromHeaders();
    const log = logger.child({ requestId, action: "approveRefund", orderId });

    // 获取订单信息
    const order = await db.query.orders.findFirst({
      where: eq(orders.id, orderId),
    });

    if (!order) {
      log.warn("审批退款：订单不存在");
      return { success: false, message: "订单不存在" };
    }

    if (order.status !== "refund_pending") {
      log.warn({ status: order.status, orderNo: order.orderNo }, "审批退款：订单状态不允许");
      return { success: false, message: "该订单不在退款审核中" };
    }

    if (!order.tradeNo) {
      log.error({ orderNo: order.orderNo }, "审批退款：缺少 tradeNo");
      return { success: false, message: "订单缺少支付流水号，无法退款" };
    }

    // 调用 餘額 退款接口
    const refundResult = await refundOrder(order.tradeNo, order.totalAmount);

    if (refundResult.code !== 1) {
      log.error(
        { refundCode: refundResult.code, refundMsg: refundResult.msg, orderNo: order.orderNo },
        "餘額 退款接口返回错误"
      );
      return { 
        success: false, 
        message: `退款失败: ${refundResult.msg || "支付平台返回错误"}` 
      };
    }

    // 更新订单状态
    await db
      .update(orders)
      .set({
        status: "refunded",
        adminRemark: adminRemark || "退款已通过",
        refundedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));

    // 将卡密状态改回可用（如果需要回收卡密）
    // 注意：根据业务需求，退款后卡密可能需要标记为已使用或回收
    // 这里我们将其改回 available 以便重新销售
    await db
      .update(cards)
      .set({
        status: "available",
        orderId: null,
        soldAt: null,
      })
      .where(eq(cards.orderId, orderId));

    revalidatePath("/admin/orders");
    revalidatePath("/order/my");

    log.info({ orderNo: order.orderNo, tradeNo: order.tradeNo }, "退款成功");
    return { success: true, message: "退款成功" };
  } catch (error) {
    logger.error({ err: error, action: "approveRefund", orderId }, "审批退款失败");
    return {
      success: false,
      message: error instanceof Error ? error.message : "退款操作失败",
    };
  }
}

/**
 * 管理员审批退款 - 拒绝
 */
export async function rejectRefund(
  orderId: string,
  adminRemark?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, message: "需要管理员权限" };
  }

  try {
    const requestId = await getRequestIdFromHeaders();
    const log = logger.child({ requestId, action: "rejectRefund", orderId });

    const order = await db.query.orders.findFirst({
      where: eq(orders.id, orderId),
    });

    if (!order) {
      log.warn("拒绝退款：订单不存在");
      return { success: false, message: "订单不存在" };
    }

    if (order.status !== "refund_pending") {
      log.warn({ status: order.status, orderNo: order.orderNo }, "拒绝退款：订单状态不允许");
      return { success: false, message: "该订单不在退款审核中" };
    }

    // 更新订单状态为已拒绝，并恢复为已完成状态
    await db
      .update(orders)
      .set({
        status: "refund_rejected",
        adminRemark: adminRemark || "退款申请已拒绝",
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));

    revalidatePath("/admin/orders");
    revalidatePath("/order/my");

    log.info({ orderNo: order.orderNo }, "已拒绝退款申请");
    return { success: true, message: "已拒绝退款申请" };
  } catch (error) {
    logger.error({ err: error, action: "rejectRefund", orderId }, "拒绝退款失败");
    return {
      success: false,
      message: error instanceof Error ? error.message : "操作失败",
    };
  }
}

/**
 * 获取退款订单列表（管理员）
 */
export async function getRefundOrders() {
  try {
    await requireAdmin();
  } catch {
    return { success: false, message: "需要管理员权限", data: [] };
  }

  try {
    const refundOrders = await db.query.orders.findMany({
      where: eq(orders.status, "refund_pending"),
      orderBy: [desc(orders.refundRequestedAt)],
    });

    return {
      success: true,
      data: refundOrders,
    };
  } catch (error) {
    console.error("获取退款订单失败:", error);
    return {
      success: false,
      message: "获取退款订单失败",
      data: [],
    };
  }
}

/**
 * 获取退款功能是否启用
 * 前端根据此状态决定是否显示退款相关按钮
 */
export async function getRefundEnabled(): Promise<boolean> {
  return isRefundEnabled();
}

/**
 * 获取退款模式
 */
export async function getOrderRefundMode(): Promise<RefundMode> {
  return getRefundMode();
}

/**
 * 获取客户端退款所需的参数
 * 用于客户端模式下，前端直接调用 餘額 API
 */
export async function getClientRefundData(
  orderId: string
): Promise<{ 
  success: boolean; 
  message: string; 
  data?: ClientRefundParams;
}> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, message: "需要管理员权限" };
  }

  const mode = getRefundMode();
  if (mode !== 'client') {
    return { success: false, message: "当前不是客户端退款模式" };
  }

  try {
    const requestId = await getRequestIdFromHeaders();
    const log = logger.child({ requestId, action: "getClientRefundData", orderId });

    const order = await db.query.orders.findFirst({
      where: eq(orders.id, orderId),
    });

    if (!order) {
      log.warn("获取客户端退款参数：订单不存在");
      return { success: false, message: "订单不存在" };
    }

    if (order.status !== "refund_pending") {
      log.warn({ status: order.status, orderNo: order.orderNo }, "获取客户端退款参数：订单状态不允许");
      return { success: false, message: "该订单不在退款审核中" };
    }

    if (!order.tradeNo) {
      log.error({ orderNo: order.orderNo }, "获取客户端退款参数：缺少 tradeNo");
      return { success: false, message: "订单缺少支付流水号，无法退款" };
    }

    const params = getClientRefundParams(order.tradeNo, order.totalAmount);
    log.info({ orderNo: order.orderNo }, "获取客户端退款参数成功");
    return { success: true, message: "获取成功", data: params };
  } catch (error) {
    logger.error({ err: error, action: "getClientRefundData", orderId }, "获取客户端退款参数失败");
    return {
      success: false,
      message: error instanceof Error ? error.message : "获取退款参数失败",
    };
  }
}

/**
 * 客户端退款成功后标记订单已退款
 * 用于客户端模式下，前端调用 餘額 API 成功后更新数据库
 */
export async function markOrderRefunded(
  orderId: string,
  adminRemark?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, message: "需要管理员权限" };
  }

  try {
    const requestId = await getRequestIdFromHeaders();
    const log = logger.child({ requestId, action: "markOrderRefunded", orderId });

    const order = await db.query.orders.findFirst({
      where: eq(orders.id, orderId),
    });

    if (!order) {
      log.warn("标记退款：订单不存在");
      return { success: false, message: "订单不存在" };
    }

    if (order.status !== "refund_pending") {
      log.warn({ status: order.status, orderNo: order.orderNo }, "标记退款：订单状态不允许");
      return { success: false, message: "该订单不在退款审核中" };
    }

    // 更新订单状态
    await db
      .update(orders)
      .set({
        status: "refunded",
        adminRemark: adminRemark || "退款已通过（客户端模式）",
        refundedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));

    // 将卡密状态改回可用
    await db
      .update(cards)
      .set({
        status: "available",
        orderId: null,
        soldAt: null,
      })
      .where(eq(cards.orderId, orderId));

    revalidatePath("/admin/orders");
    revalidatePath("/order/my");

    log.info({ orderNo: order.orderNo, tradeNo: order.tradeNo }, "订单已标记为已退款");
    return { success: true, message: "订单状态已更新为已退款" };
  } catch (error) {
    logger.error({ err: error, action: "markOrderRefunded", orderId }, "标记订单已退款失败");
    return {
      success: false,
      message: error instanceof Error ? error.message : "操作失败",
    };
  }
}
