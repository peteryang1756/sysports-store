/**
 * Credit 平台支付集成
 * 根據 THIRD_PARTY_PAYMENT_GUIDE (1).md 實現
 */

import crypto from "crypto";

/**
 * 初始化一次性支付
 * @param amount 支付金額（積分數量）
 * @param orderId 訂單號
 * @param description 商品描述
 * @param returnUrl 返回 URL
 * @returns 支付初始化結果，包含 checkoutUrl
 */
export async function initializeCheckout(
  amount: number,
  orderId: string,
  description: string,
  returnUrl: string
): Promise<{
  success: boolean;
  checkoutUrl?: string;
  checkoutId?: string;
  expiresAt?: string;
  error?: string;
}> {
  const clientId = process.env.CREDIT_CLIENT_ID;
  const clientSecret = process.env.CREDIT_CLIENT_SECRET;
  const apiBaseUrl = process.env.CREDIT_API_BASE_URL;

  if (!clientId || !clientSecret || !apiBaseUrl) {
    throw new Error("Credit 平台配置未設置：請在 .env 文件中配置 CREDIT_CLIENT_ID、CREDIT_CLIENT_SECRET 和 CREDIT_API_BASE_URL");
  }

  try {
    const response = await fetch(`${apiBaseUrl}/api/v1/checkout/initiate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientId,
        amount,
        orderId,
        description,
        returnUrl,
      }),
    });

    const result = await response.json();

    if (!response.ok) {
      console.error("Credit 平台支付初始化失敗:", result);
      return {
        success: false,
        error: result.error || "支付初始化失敗",
      };
    }

    return result;
  } catch (error) {
    console.error("Credit 平台 API 調用失敗:", error);
    return {
      success: false,
      error: "網絡請求失敗，請稍後重試",
    };
  }
}

/**
 * 查詢支付狀態
 * @param checkoutId 支付會話 ID
 * @returns 支付狀態查詢結果
 */
export async function getCheckoutStatus(
  checkoutId: string
): Promise<{
  success: boolean;
  status?: string;
  amount?: number;
  orderId?: string;
  error?: string;
}> {
  const clientId = process.env.CREDIT_CLIENT_ID;
  const apiBaseUrl = process.env.CREDIT_API_BASE_URL;

  if (!clientId || !apiBaseUrl) {
    throw new Error("Credit 平台配置未設置");
  }

  try {
    const response = await fetch(
      `${apiBaseUrl}/api/v1/checkout/status?checkoutId=${checkoutId}`,
      {
        method: "GET",
        headers: {
          "Accept": "application/json",
        },
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("Credit 平台支付狀態查詢失敗:", result);
      return {
        success: false,
        error: result.error || "狀態查詢失敗",
      };
    }

    return result;
  } catch (error) {
    console.error("Credit 平台 API 調用失敗:", error);
    return {
      success: false,
      error: "網絡請求失敗，請稍後重試",
    };
  }
}

/**
 * 創建訂閱會話
 * @param email 用戶郵箱
 * @param amount 訂閱金額（積分數量）
 * @param billingCycle 計費週期：monthly 或 yearly
 * @param returnUrl 返回 URL
 * @returns 訂閱會話創建結果
 */
export async function createSubscriptionSession(
  email: string,
  amount: number,
  billingCycle: "monthly" | "yearly" = "monthly",
  returnUrl: string
): Promise<{
  success: boolean;
  subscriptionConfirmUrl?: string;
  sessionId?: string;
  expiresAt?: string;
  error?: string;
}> {
  const clientId = process.env.CREDIT_CLIENT_ID;
  const clientSecret = process.env.CREDIT_CLIENT_SECRET;
  const apiBaseUrl = process.env.CREDIT_API_BASE_URL;

  if (!clientId || !clientSecret || !apiBaseUrl) {
    throw new Error("Credit 平台配置未設置");
  }

  try {
    const response = await fetch(`${apiBaseUrl}/api/v1/subscription/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientId,
        clientSecret,
        email,
        amount,
        billingCycle,
        returnUrl,
      }),
    });

    const result = await response.json();

    if (!response.ok) {
      console.error("Credit 平台訂閱創建失敗:", result);
      return {
        success: false,
        error: result.error || "訂閱創建失敗",
      };
    }

    return result;
  } catch (error) {
    console.error("Credit 平台 API 調用失敗:", error);
    return {
      success: false,
      error: "網絡請求失敗，請稍後重試",
    };
  }
}

/**
 * 查詢用戶訂閱列表
 * @param email 用戶郵箱
 * @returns 訂閱列表查詢結果
 */
export async function listSubscriptions(
  email: string
): Promise<{
  success: boolean;
  subscriptions?: Array<{
    id: string;
    amount: number;
    billingCycle: string;
    status: string;
    nextBillingDate?: string;
  }>;
  error?: string;
}> {
  const clientId = process.env.CREDIT_CLIENT_ID;
  const apiBaseUrl = process.env.CREDIT_API_BASE_URL;

  if (!clientId || !apiBaseUrl) {
    throw new Error("Credit 平台配置未設置");
  }

  try {
    const response = await fetch(
      `${apiBaseUrl}/api/v1/subscription/list?email=${email}`,
      {
        method: "GET",
        headers: {
          "Accept": "application/json",
        },
      }
    );

    const result = await response.json();

    if (!response.ok) {
      console.error("Credit 平台訂閱列表查詢失敗:", result);
      return {
        success: false,
        error: result.error || "訂閱列表查詢失敗",
      };
    }

    return result;
  } catch (error) {
    console.error("Credit 平台 API 調用失敗:", error);
    return {
      success: false,
      error: "網絡請求失敗，請稍後重試",
    };
  }
}

/**
 * 取消訂閱
 * @param subscriptionId 訂閱 ID
 * @returns 取消訂閱結果
 */
export async function cancelSubscription(
  subscriptionId: string
): Promise<{
  success: boolean;
  error?: string;
}> {
  const clientId = process.env.CREDIT_CLIENT_ID;
  const clientSecret = process.env.CREDIT_CLIENT_SECRET;
  const apiBaseUrl = process.env.CREDIT_API_BASE_URL;

  if (!clientId || !clientSecret || !apiBaseUrl) {
    throw new Error("Credit 平台配置未設置");
  }

  try {
    const response = await fetch(`${apiBaseUrl}/api/v1/subscription/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientId,
        clientSecret,
        subscriptionId,
      }),
    });

    const result = await response.json();

    if (!response.ok) {
      console.error("Credit 平台訂閱取消失敗:", result);
      return {
        success: false,
        error: result.error || "訂閱取消失敗",
      };
    }

    return { success: true };
  } catch (error) {
    console.error("Credit 平台 API 調用失敗:", error);
    return {
      success: false,
      error: "網絡請求失敗，請稍後重試",
    };
  }
}

/**
 * 驗證支付 Webhook 簽名（HMAC-SHA256）
 * @param payload Webhook 負載
 * @param clientSecret 客戶端密鑰
 * @returns 簽名是否有效
 */
export function verifyPaymentWebhook(
  payload: any,
  clientSecret: string
): boolean {
  const { checkoutId, orderId, amount, status, timestamp, signature } = payload;
  
  if (!signature) {
    return false;
  }

  const signContent = `checkoutId=${checkoutId}&orderId=${orderId}&amount=${amount}&status=${status}&timestamp=${timestamp}`;
  
  const expectedSignature = crypto
    .createHmac("sha256", clientSecret)
    .update(signContent)
    .digest("hex");

  return signature === expectedSignature;
}

/**
 * 驗證訂閱 Webhook 簽名（MD5）
 * @param payload Webhook 負載
 * @param clientSecret 客戶端密鑰
 * @returns 簽名是否有效
 */
export function verifySubscriptionWebhook(
  payload: any,
  clientSecret: string
): boolean {
  const { subscriptionId, email, amount, event, timestamp, signature } = payload;
  
  if (!signature) {
    return false;
  }

  const signContent = `subscriptionId=${subscriptionId}&email=${email}&amount=${amount}&event=${event}&timestamp=${timestamp}`;
  
  const expectedSignature = crypto
    .createHash("md5")
    .update(signContent + clientSecret)
    .digest("hex");

  return signature === expectedSignature;
}

/**
 * Webhook 事件類型
 */
export type WebhookEvent = 
  | "payment.success"
  | "subscription.created"
  | "subscription.billing.success"
  | "subscription.billing.failed"
  | "subscription.cancelled";

/**
 * 支付狀態映射
 */
export const STATUS_MAPPING = {
  pending: "待支付",
  completed: "已完成", 
  paid: "已支付",
  failed: "支付失敗",
  expired: "已過期",
} as const;

/**
 * 訂閱狀態映射
 */
export const SUBSCRIPTION_STATUS_MAPPING = {
  active: "進行中",
  cancelled: "已取消",
  failed: "扣款失敗",
} as const;