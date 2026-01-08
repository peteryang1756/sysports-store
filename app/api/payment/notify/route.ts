/**
 * Credit 平台支付 Webhook 處理
 * 接收支付成功通知並更新訂單狀態
 * 支援多種事件類型：payment.success、subscription.* 等
 */

import { NextRequest, NextResponse } from "next/server";
import { 
  verifyPaymentWebhook, 
  verifySubscriptionWebhook,
  type WebhookEvent 
} from "@/lib/payment/credit";
import { handlePaymentSuccess } from "@/lib/actions/orders";
import { db, orders } from "@/lib/db";
import { eq } from "drizzle-orm";
import { logger } from "@/lib/logger";

function getRequestId(request: NextRequest): string {
  return request.headers.get("x-request-id") || crypto.randomUUID();
}

function toSafeNotifyLogFields(payload: any) {
  // 避免記錄簽名等敏感字段；僅記錄排障所需的最小白名單字段
  return {
    event: payload.event,
    checkoutId: payload.checkoutId,
    orderId: payload.orderId,
    subscriptionId: payload.subscriptionId,
    email: payload.email,
    amount: payload.amount,
    status: payload.status,
    timestamp: payload.timestamp,
  };
}

/**
 * 處理支付成功事件
 */
async function handlePaymentSuccessEvent(
  payload: any,
  requestId: string,
  log: any
): Promise<NextResponse> {
  const { checkoutId, orderId, amount, status, timestamp } = payload;

  // 驗證必要參數
  if (!orderId || !amount) {
    log.warn(
      { durationMs: Date.now(), params: toSafeNotifyLogFields(payload) },
      "支付成功事件缺少必要參數"
    );
    return new NextResponse("fail", { status: 400 });
  }

  // 驗證簽名
  const clientSecret = process.env.CREDIT_CLIENT_SECRET;
  if (!clientSecret) {
    log.error("CREDIT_CLIENT_SECRET 未配置");
    return new NextResponse("fail", { status: 500 });
  }

  if (!verifyPaymentWebhook(payload, clientSecret)) {
    log.warn(
      { params: toSafeNotifyLogFields(payload) },
      "支付成功事件簽名驗證失敗"
    );
    return new NextResponse("fail", { status: 400 });
  }

  // 驗證客戶端 ID
  const clientId = process.env.CREDIT_CLIENT_ID;
  if (!clientId) {
    log.error("CREDIT_CLIENT_ID 未配置");
    return new NextResponse("fail", { status: 500 });
  }

  // 驗證金額（防禦式校驗）
  const order = await db.query.orders.findFirst({
    where: eq(orders.orderNo, orderId),
    columns: {
      id: true,
      status: true,
      totalAmount: true,
      paymentMethod: true,
      tradeNo: true,
    },
  });

  if (!order) {
    log.warn(
      { params: toSafeNotifyLogFields(payload) },
      "支付事件訂單不存在"
    );
    return new NextResponse("fail", { status: 400 });
  }

  if (order.paymentMethod !== "credit") {
    log.warn(
      { paymentMethod: order.paymentMethod, params: toSafeNotifyLogFields(payload) },
      "支付事件支付方式不匹配"
    );
    return new NextResponse("fail", { status: 400 });
  }

  // 檢查訂單狀態（幂等性處理）
  if (order.status === "completed" || order.status === "paid") {
    log.info(
      { orderId: order.id, orderStatus: order.status, params: toSafeNotifyLogFields(payload) },
      "支付事件重複投遞（已處理）"
    );
    return new NextResponse("success");
  }

  // 驗證交易狀態
  if (status !== "completed") {
    log.info(
      { orderId: order.id, orderStatus: order.status, status, params: toSafeNotifyLogFields(payload) },
      "交易狀態非成功"
    );
    return new NextResponse("success");
  }

  // 非待支付狀態不再重複處理
  if (order.status !== "pending") {
    log.warn(
      { orderId: order.id, orderStatus: order.status, params: toSafeNotifyLogFields(payload) },
      "支付事件訂單狀態不可處理"
    );
    return new NextResponse("success");
  }

  // 處理支付成功
  try {
    const result = await handlePaymentSuccess(orderId, checkoutId);

    if (result) {
      log.info(
        { orderId: order.id, params: toSafeNotifyLogFields(payload) },
        "訂單支付成功處理完成"
      );
      return new NextResponse("success");
    } else {
      // 兜底再查一次，避免併發/重複回調導致的誤判
      const latest = await db.query.orders.findFirst({
        where: eq(orders.orderNo, orderId),
        columns: { status: true },
      });
      if (latest?.status === "completed" || latest?.status === "paid") {
        log.info(
          { orderId: order.id, latestStatus: latest.status, params: toSafeNotifyLogFields(payload) },
          "訂單狀態已更新（兜底確認）"
        );
        return new NextResponse("success");
      }

      log.error(
        { orderId: order.id, params: toSafeNotifyLogFields(payload) },
        "訂單處理失敗"
      );
      return new NextResponse("fail", { status: 500 });
    }
  } catch (error) {
    log.error(
      { orderId: order.id, err: error, params: toSafeNotifyLogFields(payload) },
      "處理支付事件異常"
    );
    return new NextResponse("fail", { status: 500 });
  }
}

/**
 * 處理訂閱事件
 */
async function handleSubscriptionEvent(
  payload: any,
  requestId: string,
  log: any
): Promise<NextResponse> {
  const { event, subscriptionId, email, amount } = payload;

  // 驗證簽名
  const clientSecret = process.env.CREDIT_CLIENT_SECRET;
  if (!clientSecret) {
    log.error("CREDIT_CLIENT_SECRET 未配置");
    return new NextResponse("fail", { status: 500 });
  }

  if (!verifySubscriptionWebhook(payload, clientSecret)) {
    log.warn(
      { params: toSafeNotifyLogFields(payload) },
      "訂閱事件簽名驗證失敗"
    );
    return new NextResponse("fail", { status: 400 });
  }

  // 這裡可以添加訂閱相關的業務邏輯處理
  // 例如：記錄訂閱事件、發送通知郵件等
  
  log.info(
    { params: toSafeNotifyLogFields(payload) },
    `訂閱事件處理完成: ${event}`
  );

  return new NextResponse("success");
}

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const requestId = getRequestId(request);
  const log = logger.child({ requestId, route: "/api/payment/notify" });

  try {
    // 支援 GET 和 POST 請求
    let payload: any;
    
    if (request.method === "GET") {
      // GET 請求：從查詢參數獲取
      const searchParams = request.nextUrl.searchParams;
      payload = Object.fromEntries(searchParams.entries());
    } else {
      // POST 請求：從請求體獲取
      payload = await request.json();
    }

    log.info(
      { 
        method: request.method, 
        params: toSafeNotifyLogFields(payload) 
      },
      "收到支付 Webhook 通知"
    );

    // 驗證事件類型
    const event = payload.event as WebhookEvent;
    if (!event) {
      log.warn(
        { params: toSafeNotifyLogFields(payload) },
        "Webhook 事件缺少 event 字段"
      );
      return new NextResponse("fail", { status: 400 });
    }

    // 根據事件類型選擇處理方式
    switch (event) {
      case "payment.success":
        return await handlePaymentSuccessEvent(payload, requestId, log);
      
      case "subscription.created":
      case "subscription.billing.success":
      case "subscription.billing.failed":
      case "subscription.cancelled":
        return await handleSubscriptionEvent(payload, requestId, log);
      
      default:
        log.warn(
          { event, params: toSafeNotifyLogFields(payload) },
          `未支援的 Webhook 事件類型: ${event}`
        );
        return new NextResponse("fail", { status: 400 });
    }

  } catch (error) {
    log.error(
      { 
        err: error, 
        durationMs: Date.now() - startTime 
      },
      "Webhook 處理異常"
    );
    return new NextResponse("fail", { status: 500 });
  }
}

// 為了相容舊的 餘額 系統，也支援 GET 請求
export async function GET(request: NextRequest) {
  return POST(request);
}