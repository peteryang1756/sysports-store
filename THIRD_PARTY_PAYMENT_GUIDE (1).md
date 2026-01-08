# 第三方支付與訂閱整合指南

## 概述

此文檔說明如何將您的網站與 Credit 平台整合，實現積分支付和訂閱功能。

## 整合流程

### 一次性支付流程

```
您的網站                Credit 平台               用戶
   |                        |                      |
   |  1. 初始化支付          |                      |
   |----------------------->|                      |
   |  返回 checkoutUrl       |                      |
   |<-----------------------|                      |
   |                        |                      |
   |  2. 重定向用戶          |                      |
   |-------------------------------------------->  |
   |                        |  3. 用戶確認支付      |
   |                        |<---------------------|
   |                        |                      |
   |                        |  4. 扣除積分          |
   |                        |-------------------->  |
   |                        |                      |
   |  5. Webhook 通知        |                      |
   |<-----------------------|                      |
   |                        |                      |
   |                        |  6. 返回您的網站      |
   |<---------------------------------------------|
```

### 訂閱流程

```
您的網站                Credit 平台               用戶
   |                        |                      |
   |  1. 創建訂閱會話        |                      |
   |----------------------->|                      |
   |  返回 subscriptionConfirmUrl                  |
   |<-----------------------|                      |
   |                        |                      |
   |  2. 重定向用戶          |                      |
   |-------------------------------------------->  |
   |                        |  3. 用戶確認訂閱      |
   |                        |<---------------------|
   |                        |                      |
   |                        |  4. 首次扣款          |
   |                        |-------------------->  |
   |                        |                      |
   |  5. Webhook 通知        |                      |
   |<-----------------------|                      |
   |                        |                      |
   |                        |  6. 返回您的網站      |
   |<---------------------------------------------|
   |                        |                      |
   |                        |  後續週期自動扣款...   |
```

## 快速開始

### 1. 獲取 API 憑證

聯繫管理員在 Credit 平台後台為您創建應用，您將獲得：
- `clientId`: 應用標識符（格式：`app_xxxxxxxxxxxx`）
- `clientSecret`: 密鑰（格式：`secret_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`）

**重要**：請妥善保管 `clientSecret`，不要在前端代碼中暴露。

### 2. 初始化支付（一次性）

在您的服務器端調用初始化支付 API：

```bash
curl -X POST https://credit.your-domain.com/api/v1/checkout/initiate \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "app_xxxxxxxxxxxx",
    "amount": 100,
    "orderId": "ORDER-12345",
    "description": "購買 VIP 會員",
    "returnUrl": "https://your-site.com/payment/callback"
  }'
```

**請求參數：**

| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| clientId | string | 是 | 您的應用 Client ID |
| amount | number | 是 | 支付金額（積分數量） |
| orderId | string | 是 | 您的網站訂單號 |
| description | string | 是 | 商品描述 |
| returnUrl | string | 是 | 支付完成後的返回 URL |
| userId | string | 否 | 用戶 ID（如果已知） |

**成功響應：**

```json
{
  "success": true,
  "checkoutUrl": "https://credit.your-domain.com/checkout?checkoutId=xxx",
  "checkoutId": "clxxxxxxxxxx",
  "expiresAt": "2024-01-01T12:34:56.789Z"
}
```

### 3. 創建訂閱

在您的服務器端調用創建訂閱 API：

```bash
curl -X POST https://credit.your-domain.com/api/v1/subscription/create \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "app_xxxxxxxxxxxx",
    "clientSecret": "secret_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    "email": "user@example.com",
    "amount": 100,
    "billingCycle": "monthly",
    "returnUrl": "https://your-site.com/subscription/callback"
  }'
```

**請求參數：**

| 參數 | 類型 | 必填 | 說明 |
|------|------|------|------|
| clientId | string | 是 | 您的應用 Client ID |
| clientSecret | string | 是 | 您的應用 Client Secret |
| email | string | 是 | 用戶 Email（需與 Credit 平台帳號一致） |
| amount | number | 是 | 訂閱金額（積分數量） |
| billingCycle | string | 否 | 計費週期："monthly"（預設）或 "yearly" |
| returnUrl | string | 是 | 訂閱完成後的返回 URL |
| metadata | object | 否 | 自訂元數據 |

**成功響應：**

```json
{
  "success": true,
  "subscriptionConfirmUrl": "https://credit.your-domain.com/subscription?sessionId=xxx",
  "sessionId": "clxxxxxxxxxx",
  "expiresAt": "2024-01-01T12:34:56.789Z"
}
```

### 4. 重定向用戶

將用戶重定向到返回的 `checkoutUrl`（支付）或 `subscriptionConfirmUrl`（訂閱）。用戶將在 Credit 平台完成確認。

### 5. 實現 Webhook

在您的服務器實現 Webhook 端點，接收結果通知：

```javascript
// Node.js/Express 示例
const crypto = require('crypto');

app.post('/webhook', (req, res) => {
  const payload = req.body;
  
  // 根據事件類型選擇驗證方法
  if (payload.event === 'payment.success') {
    if (!verifyPaymentWebhook(payload, process.env.CLIENT_SECRET)) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
    // 處理支付成功
    console.log('Payment successful for order:', payload.orderId);
  } else if (payload.event.startsWith('subscription.')) {
    if (!verifySubscriptionWebhook(payload, process.env.CLIENT_SECRET)) {
      return res.status(401).json({ error: 'Invalid signature' });
    }
    // 處理訂閱事件
    console.log('Subscription event:', payload.event, 'for:', payload.email);
  }
  
  res.json({ received: true });
});

// 驗證支付 Webhook（HMAC-SHA256）
function verifyPaymentWebhook(payload, clientSecret) {
  const { checkoutId, orderId, amount, status, timestamp, signature } = payload;
  const signContent = `checkoutId=${checkoutId}&orderId=${orderId}&amount=${amount}&status=${status}&timestamp=${timestamp}`;
  const expectedSignature = crypto
    .createHmac('sha256', clientSecret)
    .update(signContent)
    .digest('hex');
  return signature === expectedSignature;
}

// 驗證訂閱 Webhook（MD5）
function verifySubscriptionWebhook(payload, clientSecret) {
  const { subscriptionId, email, amount, event, timestamp, signature } = payload;
  const signContent = `subscriptionId=${subscriptionId}&email=${email}&amount=${amount}&event=${event}&timestamp=${timestamp}`;
  const expectedSignature = crypto
    .createHash('md5')
    .update(signContent + clientSecret)
    .digest('hex');
  return signature === expectedSignature;
}
```

## API 端點

### 支付 API

#### 初始化支付

`POST /api/v1/checkout/initiate`

創建支付訂單並獲取支付頁面 URL。

#### 查詢支付狀態

`GET /api/v1/checkout/status?checkoutId=xxx`

查詢支付訂單狀態。

### 訂閱 API

#### 創建訂閱會話

`POST /api/v1/subscription/create`

創建訂閱會話並獲取確認頁面 URL。用戶確認後才會創建訂閱並執行首次扣款。

#### 確認訂閱

`POST /api/v1/subscription/confirm`

（由前端頁面調用）確認訂閱，創建訂閱並執行首次扣款。

#### 查詢用戶訂閱

`GET /api/v1/subscription/list?email=xxx`

查詢用戶的訂閱列表。

#### 取消訂閱

`POST /api/v1/subscription/cancel`

取消指定訂閱。

#### 查詢訂閱詳情

`GET /api/v1/subscription/[id]`

查詢單個訂閱的詳細信息。

## 狀態說明

### 支付狀態

| 狀態 | 說明 |
|------|------|
| pending | 待支付 |
| completed | 支付成功 |
| failed | 支付失敗 |
| expired | 已過期 |

### 訂閱會話狀態

| 狀態 | 說明 |
|------|------|
| pending | 待確認 |
| completed | 已確認 |
| expired | 已過期 |

### 訂閱狀態

| 狀態 | 說明 |
|------|------|
| active | 進行中 |
| cancelled | 已取消 |
| failed | 扣款失敗 |

## Webhook 通知

### 支付成功

```json
{
  "event": "payment.success",
  "checkoutId": "clxxxxxxxxxx",
  "orderId": "ORDER-12345",
  "amount": 100,
  "status": "completed",
  "timestamp": "2024-01-01T12:05:00.000Z",
  "signature": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

### 訂閱創建成功

```json
{
  "event": "subscription.created",
  "subscriptionId": "clxxxxxxxxxx",
  "email": "user@example.com",
  "amount": 100,
  "nextBillingDate": "2024-02-01",
  "timestamp": "2024-01-01T12:05:00.000Z",
  "signature": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

### 訂閱扣款成功

```json
{
  "event": "subscription.billing.success",
  "subscriptionId": "clxxxxxxxxxx",
  "email": "user@example.com",
  "amount": 100,
  "billingDate": "2024-01-01",
  "nextBillingDate": "2024-02-01",
  "currentBalance": 900,
  "timestamp": "2024-01-01T12:05:00.000Z",
  "signature": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

### 訂閱扣款失敗

```json
{
  "event": "subscription.billing.failed",
  "subscriptionId": "clxxxxxxxxxx",
  "email": "user@example.com",
  "amount": 100,
  "billingDate": "2024-01-01",
  "reason": "insufficient_balance",
  "currentBalance": 50,
  "timestamp": "2024-01-01T12:05:00.000Z",
  "signature": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

### 訂閱取消

```json
{
  "event": "subscription.cancelled",
  "subscriptionId": "clxxxxxxxxxx",
  "email": "user@example.com",
  "amount": 100,
  "timestamp": "2024-01-01T12:05:00.000Z",
  "signature": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

## 簽名驗證

### 支付 Webhook 簽名（HMAC-SHA256）

```
簽名內容 = "checkoutId={checkoutId}&orderId={orderId}&amount={amount}&status={status}&timestamp={timestamp}"
簽名 = HMAC-SHA256(簽名內容, clientSecret)
```

### 訂閱 Webhook 簽名（MD5）

```
簽名內容 = "subscriptionId={subscriptionId}&email={email}&amount={amount}&event={event}&timestamp={timestamp}"
簽名 = MD5(簽名內容 + clientSecret)
```

### PHP 驗證示例

```php
<?php
function verifyPaymentWebhook($payload, $clientSecret) {
    $signContent = "checkoutId={$payload['checkoutId']}&orderId={$payload['orderId']}&amount={$payload['amount']}&status={$payload['status']}&timestamp={$payload['timestamp']}";
    $expectedSignature = hash_hmac('sha256', $signContent, $clientSecret);
    return hash_equals($expectedSignature, $payload['signature']);
}

function verifySubscriptionWebhook($payload, $clientSecret) {
    $signContent = "subscriptionId={$payload['subscriptionId']}&email={$payload['email']}&amount={$payload['amount']}&event={$payload['event']}&timestamp={$payload['timestamp']}";
    $expectedSignature = md5($signContent . $clientSecret);
    return hash_equals($expectedSignature, $payload['signature']);
}
?>
```

### Python 驗證示例

```python
import hmac
import hashlib

def verify_payment_webhook(payload, client_secret):
    sign_content = f"checkoutId={payload['checkoutId']}&orderId={payload['orderId']}&amount={payload['amount']}&status={payload['status']}&timestamp={payload['timestamp']}"
    expected_signature = hmac.new(
        client_secret.encode(),
        sign_content.encode(),
        hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(expected_signature, payload['signature'])

def verify_subscription_webhook(payload, client_secret):
    sign_content = f"subscriptionId={payload['subscriptionId']}&email={payload['email']}&amount={payload['amount']}&event={payload['event']}&timestamp={payload['timestamp']}"
    expected_signature = hashlib.md5(
        (sign_content + client_secret).encode()
    ).hexdigest()
    return expected_signature == payload['signature']
```

## 重試機制

系統為所有類型的 Webhook 通知（支付和訂閱）提供持久化的重試機制。如果您的 Webhook 端點返回非 2xx 狀態碼或超時（10 秒），系統會自動重試：

- 第 1 次重試：5 秒後
- 第 2 次重試：30 秒後
- 第 3 次重試：60 秒後

超過 3 次重試後，系統會停止重試並將日誌標記為最終失敗。您可以通過管理後台查看 Webhook 發送日誌和響應詳情。

## 錯誤碼

| 錯誤碼 | 說明 |
|--------|------|
| INVALID_PARAMS | 參數錯誤 |
| INVALID_AMOUNT | 金額格式錯誤 |
| INVALID_CLIENT | 無效的 Client ID |
| INVALID_SECRET | 無效的 Client Secret |
| APP_DISABLED | 應用已被禁用 |
| CHECKOUT_NOT_FOUND | 支付訂單不存在 |
| CHECKOUT_EXPIRED | 支付訂單已過期 |
| SESSION_NOT_FOUND | 訂閱會話不存在 |
| SESSION_EXPIRED | 訂閱會話已過期 |
| ALREADY_COMPLETED | 訂單/訂閱已完成 |
| INSUFFICIENT_BALANCE | 餘額不足 |
| DUPLICATE_SUBSCRIPTION | 用戶已有進行中的訂閱 |
| EMAIL_MISMATCH | 登入帳號與訂閱帳號不符 |
| INTERNAL_ERROR | 內部錯誤 |

## 常見問題

### Q: 訂單/訂閱會話有效期是多久？

A: 創建後 30 分鐘內有效。

### Q: 用戶餘額不足時會發生什麼？

A: 用戶會看到 Stripe 充值選項，充值成功後會自動返回確認頁面。

### Q: 訂閱會在什麼時候自動扣款？

A: 系統每天會檢查到期的訂閱並執行扣款。首次扣款在用戶確認訂閱時立即執行。

### Q: 訂閱的 email 必須與 Credit 平台帳號一致嗎？

A: 是的，用戶必須使用與訂閱會話中指定的 email 相同的帳號登入才能確認訂閱。

### Q: 如何測試 Webhook？

A: 您可以使用 [webhook.site](https://webhook.site) 或 ngrok 來測試本地開發環境的 Webhook。

### Q: 支付/訂閱完成後用戶會被導向哪裡？

A: 用戶會被導向您在初始化時提供的 `returnUrl`。

### Q: 可以查詢歷史訂單嗎？

A: 可以通過查詢支付狀態 API 查詢特定訂單的狀態。

## 測試指南

### 本地開發測試

1. 使用 ngrok 暴露本地服務器：
   ```bash
   ngrok http 3000
   ```

2. 將 ngrok URL 作為 Webhook URL 註冊應用

3. 發起測試支付/訂閱並驗證 Webhook 接收

### 測試用例

1. **正常支付流程**
   - 用戶餘額充足
   - 驗證扣費正確
   - 驗證 Webhook 通知

2. **正常訂閱流程**
   - 用戶餘額充足
   - 驗證首次扣費正確
   - 驗證 subscription.created 和 subscription.billing.success Webhook

3. **餘額不足流程**
   - 用戶餘額不足
   - 驗證跳轉 Stripe 充值
   - 驗證充值後返回確認頁面

4. **訂單/會話過期流程**
   - 等待訂單/會話過期
   - 驗證無法完成確認

5. **Webhook 重試**
   - 模擬 Webhook 失敗
   - 驗證重試機制

## 聯繫支持

如有問題，請聯繫技術支持。
