"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useSession, signIn } from "next-auth/react";
import { createOrder } from "@/lib/actions/orders";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Loader2, Minus, Plus, CheckCircle2 } from "lucide-react";

const orderFormSchema = z.object({
  quantity: z.number().int().min(1),
});

type OrderFormValues = z.infer<typeof orderFormSchema>;

interface OrderFormProps {
  productId: string;
  productName: string;
  price: number;
  stock: number;
  minQuantity: number;
  maxQuantity: number;
}

export function OrderForm({
  productId,
  productName,
  price,
  stock,
  minQuantity,
  maxQuantity,
}: OrderFormProps) {
  const [isPending, startTransition] = useTransition();
  const router = useRouter();
  const { data: session, status } = useSession();
  const effectiveMax = Math.min(maxQuantity, stock);

  // 檢查是否為 OIDC 登入用戶
  const user = session?.user as { provider?: string } | undefined;
  const isLoggedIn = user?.provider === "oidc";

  const form = useForm<OrderFormValues>({
    resolver: zodResolver(orderFormSchema),
    defaultValues: {
      quantity: minQuantity,
    },
  });

  const quantity = form.watch("quantity");
  const totalPrice = (price * quantity).toFixed(2);

  const updateQuantity = (delta: number) => {
    const newValue = quantity + delta;
    if (newValue >= minQuantity && newValue <= effectiveMax) {
      form.setValue("quantity", newValue);
    }
  };

  const handleLogin = () => {
    signIn("oidc");
  };

  const onSubmit = (values: OrderFormValues) => {
    if (!isLoggedIn) {
      toast.error("請先登入");
      return;
    }

    startTransition(async () => {
      const result = await createOrder({
        productId,
        quantity: values.quantity,
        paymentMethod: "credit", // 更新為 Credit 平台
      });

      if (result.success) {
        toast.success("訂單建立成功", {
          description: `訂單號: ${result.orderNo}`,
        });

        // 移除舊的 localStorage 邏輯，改為直接跳轉到 checkoutUrl
        if (result.checkoutUrl) {
          window.location.href = result.checkoutUrl;
        } else {
          router.push(`/order/result?orderNo=${result.orderNo}`);
        }
      } else {
        toast.error("下單失敗", {
          description: result.message,
        });
      }
    });
  };

  // 載入中
  if (status === "loading") {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // 未登入提示
  if (!isLoggedIn) {
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-center dark:border-amber-900 dark:bg-amber-950">
          <p className="text-sm text-amber-700 dark:text-amber-300">
            請登入後購買商品
          </p>
        </div>
        <Button onClick={handleLogin} className="w-full">
          {/* 替換 OIDC Logo 為通用圖標 */}
          <CheckCircle2 className="mr-2 h-4 w-4" />
          OpenID Connect 登入
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
      {/* 登入用戶提示 */}
      <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300">
        <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
        <span>
          已登入，支付完成後可在「我的訂單」查看結果
        </span>
      </div>

      {/* Quantity */}
      <div className="space-y-2">
        <Label>數量</Label>
        <div className="flex items-center gap-3">
          <div className="flex items-center rounded-md border">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-r-none"
              onClick={() => updateQuantity(-1)}
              disabled={quantity <= minQuantity}
            >
              <Minus className="h-4 w-4" />
            </Button>
            <Input
              type="number"
              className="h-9 w-14 border-0 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              value={quantity}
              onChange={(e) => {
                const val = parseInt(e.target.value);
                if (!isNaN(val) && val >= minQuantity && val <= effectiveMax) {
                  form.setValue("quantity", val);
                }
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-9 w-9 rounded-l-none"
              onClick={() => updateQuantity(1)}
              disabled={quantity >= effectiveMax}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
          <span className="text-sm text-muted-foreground">
            限購 {minQuantity}-{effectiveMax} 件
          </span>
        </div>
      </div>

      {/* Total & Submit */}
      <div className="flex items-center justify-between pt-2">
        <div>
          <span className="text-sm text-muted-foreground">{productName} × {quantity}</span>
          <div className="text-xl font-bold">{totalPrice} 餘額</div>
        </div>
        <Button type="submit" disabled={isPending}>
          {isPending ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              處理中
            </>
          ) : (
            "立即購買"
          )}
        </Button>
      </div>
    </form>
  );
}
