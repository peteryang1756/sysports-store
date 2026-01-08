import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";

const loginSchema = z.object({
  password: z.string().min(1),
});

/**
 * 獲取管理員用戶名白名單
 * 從環境變數 ADMIN_USERNAMES 讀取，逗號分隔
 * 例如: ADMIN_USERNAMES="admin1,admin2,kong"
 */
function getAdminUsernames(): string[] {
  const adminUsernames = process.env.ADMIN_USERNAMES;
  if (!adminUsernames) {
    return [];
  }
  return adminUsernames.split(",").map((name) => name.trim()).filter(Boolean);
}

// OpenID Connect Provider 配置
// 根據 Auth.md 規範實現
const OIDCProvider = {
  id: "oidc",
  name: "OpenID Connect",
  type: "oauth" as const,
  authorization: {
    url: process.env.OIDC_ISSUER 
      ? `${process.env.OIDC_ISSUER}/api/oauth/authorize`
      : "https://sysports.de/api/oauth/authorize",
    params: { 
      scope: "openid profile email" 
    },
  },
  token: {
    url: process.env.OIDC_ISSUER 
      ? `${process.env.OIDC_ISSUER}/api/oauth/token`
      : "https://sysports.de/api/oauth/token",
  },
  userinfo: {
    url: process.env.OIDC_ISSUER 
      ? `${process.env.OIDC_ISSUER}/api/oauth/userinfo`
      : "https://sysports.de/api/oauth/userinfo",
  },
  clientId: process.env.OIDC_CLIENT_ID,
  clientSecret: process.env.OIDC_CLIENT_SECRET,
  checks: ["pkce", "state"] as const,
  // OIDC 用戶信息字段處理
  profile(profile: {
    sub: string; // 用戶唯一標識（穩定）
    name?: string;
    email?: string;
    picture?: string;
  }) {
    // 重要：使用 sub claim 作為穩定的用戶 ID
    const oidcSub = profile.sub;
    
    return {
      id: oidcSub,
      name: profile.name,
      email: profile.email,
      image: profile.picture,
      // 自定義字段（不會被 NextAuth 覆蓋）
      oidcSub,
    };
  },
};

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    // OpenID Connect 登入（僅在配置了相關環境變數時啟用）
    ...(process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET
      ? [OIDCProvider]
      : []),
    // 管理員密碼登入
    Credentials({
      name: "credentials",
      credentials: {
        password: { label: "密碼", type: "password" },
      },
      async authorize(credentials) {
        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) {
          return null;
        }

        const { password } = parsed.data;
        const adminPassword = process.env.ADMIN_PASSWORD;

        if (!adminPassword) {
          console.error("ADMIN_PASSWORD 環境變數未設置");
          return null;
        }

        // 直接比較密碼（明文）
        if (password !== adminPassword) {
          return null;
        }

        // 返回固定的管理員用戶
        return {
          id: "admin",
          email: "admin@localhost",
          name: "管理員",
          role: "admin",
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, account }) {
      if (user) {
        // 獲取自定義字段 oidcSub（不會被 NextAuth 覆蓋）
        const oidcSub = (user as { oidcSub?: string }).oidcSub;
        
        // 重要：使用 oidcSub 作為穩定的用戶 ID
        // NextAuth v5 會將 user.id 替換為內部 UUID，所以我們使用自定義字段
        const stableUserId = oidcSub || account?.providerAccountId || user.id;
        
        // 設置 token 中的用戶 ID（用於後續請求）
        token.id = stableUserId;
        token.sub = stableUserId;
        token.role = (user as { role?: string }).role;
        
        // 保存 OIDC 用戶的額外信息
        if (account?.provider === "oidc") {
          token.provider = "oidc";
        }
        
        // 檢查用戶名是否在管理員白名單中
        if (token.email) {
          const adminUsernames = getAdminUsernames();
          const username = token.email.split("@")[0]; // 使用 email 前綴作為用戶名
          if (adminUsernames.includes(username)) {
            token.role = "admin";
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        // 使用 token.id 或 token.sub 作為用戶 ID（確保兼容性）
        session.user.id = (token.id || token.sub) as string;
        (session.user as { role?: string }).role = token.role as string;
        // 傳遞 OIDC 用戶信息到 session
        (session.user as { provider?: string }).provider = token.provider as string;
      }
      return session;
    },
  },
  pages: {
    signIn: "/admin/login",
  },
  session: {
    strategy: "jwt",
  },
  // Vercel 部署必需：信任代理主機
  trustHost: true,
});

