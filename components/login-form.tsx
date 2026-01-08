"use client"

import { useState } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { signIn } from "next-auth/react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { Loader2, Lock, AlertTriangle } from "lucide-react"
import { toast } from "sonner"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
  FieldError,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { LinuxDoLogo } from "@/components/icons/linuxdo-logo"
import { adminLogin } from "@/lib/actions/auth"

const loginSchema = z.object({
  password: z.string().min(1, "請輸入密碼"),
})

type LoginFormValues = z.infer<typeof loginSchema>

export function LoginForm({
  className,
  ...props
}: React.ComponentProps<"div">) {
  const [isLoading, setIsLoading] = useState(false)
  const [isOAuthLoading, setIsOAuthLoading] = useState(false)
  const [loginError, setLoginError] = useState<string | null>(null)
  const [isBlocked, setIsBlocked] = useState(false)
  const router = useRouter()
  const searchParams = useSearchParams()
  const callbackUrl = searchParams.get("callbackUrl") || "/admin"

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      password: "",
    },
  })

  const onSubmit = async (values: LoginFormValues) => {
    setIsLoading(true)
    setLoginError(null)

    try {
      const result = await adminLogin(values.password)

      if (!result.success) {
        setLoginError(result.message)
        setIsBlocked(result.blocked || false)
        toast.error("登入失败", {
          description: result.message,
        })
      } else {
        toast.success("登入成功")
        router.push(callbackUrl)
        router.refresh()
      }
    } catch {
      toast.error("登入失败", {
        description: "发生未知错误",
      })
    } finally {
      setIsLoading(false)
    }
  }

  const handleOidcLogin = async () => {
    setIsOAuthLoading(true)
    try {
      await signIn("oidc", { callbackUrl })
    } catch {
      toast.error("登入失敗", {
        description: "OIDC 登入發生錯誤",
      })
      setIsOAuthLoading(false)
    }
  }

  const isDisabled = isLoading || isOAuthLoading || isBlocked

  return (
    <div className={cn("flex flex-col", className)} {...props}>
      <Card className="overflow-hidden p-0">
        <CardContent className="grid p-0 md:grid-cols-2">
          <div className="bg-muted relative hidden md:block">
            <img
              src="/login-side.webp"
              alt="系統登入"
              className="absolute inset-0 h-full w-full object-cover"
            />
          </div>
          <form onSubmit={form.handleSubmit(onSubmit)} className="p-6">
            <FieldGroup className="gap-5">
              <div className="flex flex-col items-center gap-2 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600">
                  <Lock className="h-7 w-7 text-white" />
                </div>
                <h1 className="text-2xl font-bold">管理員登入</h1>
                <p className="text-muted-foreground text-balance">
                  請使用管理密碼或 OpenID Connect 帳號登入
                </p>
              </div>
              {/* 鎖定警告 */}
              {isBlocked && loginError && (
                <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <div>
                    <p className="font-medium">帳戶已被暫時鎖定</p>
                    <p className="mt-1 text-red-600 dark:text-red-400">{loginError}</p>
                  </div>
                </div>
              )}

              <Field>
                <FieldLabel htmlFor="password">管理密碼</FieldLabel>
                <Input
                  id="password"
                  type="password"
                  placeholder="輸入管理密碼"
                  className={cn(
                    "h-11",
                    loginError && !isBlocked && "border-red-500 focus-visible:ring-red-500"
                  )}
                  autoFocus
                  disabled={isDisabled}
                  {...form.register("password", {
                    onChange: () => {
                      if (loginError && !isBlocked) setLoginError(null)
                    }
                  })}
                />
                {form.formState.errors.password && (
                  <FieldError>
                    {form.formState.errors.password.message}
                  </FieldError>
                )}
                {loginError && !isBlocked && (
                  <FieldError>{loginError}</FieldError>
                )}
              </Field>
              <Field>
                <Button type="submit" className="h-11" disabled={isDisabled}>
                  {isLoading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      登入中...
                    </>
                  ) : (
                    "登入"
                  )}
                </Button>
              </Field>
              <FieldSeparator className="*:data-[slot=field-separator-content]:bg-card">
                或
              </FieldSeparator>
              <Field>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11"
                  disabled={isDisabled}
                  onClick={handleOidcLogin}
                >
                  {isOAuthLoading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      跳轉中...
                    </>
                  ) : (
                    <>
                      {/* 替換 OIDC Logo 為通用圖標 */}
                      <Lock className="mr-2 h-4 w-4" />
                      使用 OpenID Connect 帳號登入
                    </>
                  )}
                </Button>
              </Field>
              <FieldDescription className="text-center text-muted-foreground">
                僅限管理員帳號登入後台管理系統
              </FieldDescription>
            </FieldGroup>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
