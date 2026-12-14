/**
 * §10.4 OAuth provider adapters
 *
 * 设计目标：
 *   - 不引入 passport：协议本身只有"换 code → 换 token → 换 userinfo"三步，自己写更易看清
 *   - 三个 provider 实现同一个 OAuthProviderAdapter 接口，便于将来加微信
 *   - 每个 adapter 完全 stateless（state 由 OAuthService 签发，不在 adapter 内）
 *   - mock provider 仅 OAUTH_MOCK=true 时启用，开发期能在没注册任何 OAuth app 的情况下跑通流程
 *
 * 错误处理：
 *   - 上游 token 接口非 2xx 或 userinfo 缺关键字段 → 抛 OAuthProviderError
 *   - controller 捕获后返 OAUTH_PROVIDER_ERROR + 重定向回 /login?error=...
 */
import { ConfigService } from "@nestjs/config";
import { Injectable } from "@nestjs/common";
import type { OAuthProvider } from "@ai-novel/shared";

export class OAuthProviderError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message);
    this.name = "OAuthProviderError";
  }
}

/**
 * 从 provider 拿到的标准化用户信息。
 *
 * - providerId：在该 provider 内的稳定 ID（Google 用 sub，GitHub 用 id）
 * - email：可能为 null（GitHub 用户隐藏邮箱场景）→ 走"无邮箱注册"分支
 * - displayName / avatarUrl：用于 first-time provision User 时填默认值
 */
export interface OAuthUserInfo {
  providerId: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface OAuthProviderAdapter {
  readonly provider: OAuthProvider;
  /** 是否启用（client_id/secret 是否齐全，或 mock 是否开） */
  readonly enabled: boolean;
  /** 拼接 provider 的授权 URL（state 由调用方注入） */
  buildAuthUrl(state: string, redirectUri: string): string;
  /** 用 code 换 access_token + 拉 userinfo，返回标准化结果 */
  exchange(code: string, redirectUri: string): Promise<OAuthUserInfo>;
}

// =============================================================================
// Google (OIDC 标准)
// =============================================================================

class GoogleAdapter implements OAuthProviderAdapter {
  readonly provider = "google" as const;

  constructor(
    private readonly clientId: string | null,
    private readonly clientSecret: string | null,
  ) {}

  get enabled(): boolean {
    return !!(this.clientId && this.clientSecret);
  }

  buildAuthUrl(state: string, redirectUri: string): string {
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.searchParams.set("client_id", this.clientId!);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", "openid email profile");
    u.searchParams.set("state", state);
    // 始终请求 refresh_token 不必要（我们自管 session），保持 default 即可
    return u.toString();
  }

  async exchange(code: string, redirectUri: string): Promise<OAuthUserInfo> {
    // 1) code → token
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.clientId!,
        client_secret: this.clientSecret!,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }).toString(),
    });
    if (!tokenRes.ok) {
      throw new OAuthProviderError(
        `google token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`,
      );
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      throw new OAuthProviderError("google token response missing access_token");
    }

    // 2) token → userinfo
    const uiRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!uiRes.ok) {
      throw new OAuthProviderError(
        `google userinfo failed: ${uiRes.status} ${await uiRes.text()}`,
      );
    }
    const ui = (await uiRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };
    if (!ui.sub) {
      throw new OAuthProviderError("google userinfo missing sub");
    }
    return {
      providerId: ui.sub,
      // 只接受已验证邮箱，避免 email squatting
      email: ui.email_verified && ui.email ? ui.email.toLowerCase() : null,
      displayName: ui.name ?? null,
      avatarUrl: ui.picture ?? null,
    };
  }
}

// =============================================================================
// GitHub (OAuth 2.0，非 OIDC)
// =============================================================================

class GithubAdapter implements OAuthProviderAdapter {
  readonly provider = "github" as const;

  constructor(
    private readonly clientId: string | null,
    private readonly clientSecret: string | null,
  ) {}

  get enabled(): boolean {
    return !!(this.clientId && this.clientSecret);
  }

  buildAuthUrl(state: string, redirectUri: string): string {
    const u = new URL("https://github.com/login/oauth/authorize");
    u.searchParams.set("client_id", this.clientId!);
    u.searchParams.set("redirect_uri", redirectUri);
    u.searchParams.set("scope", "read:user user:email");
    u.searchParams.set("state", state);
    return u.toString();
  }

  async exchange(code: string, redirectUri: string): Promise<OAuthUserInfo> {
    // 1) code → token
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        code,
        client_id: this.clientId!,
        client_secret: this.clientSecret!,
        redirect_uri: redirectUri,
      }).toString(),
    });
    if (!tokenRes.ok) {
      throw new OAuthProviderError(
        `github token exchange failed: ${tokenRes.status} ${await tokenRes.text()}`,
      );
    }
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
    };
    if (!tokenJson.access_token) {
      throw new OAuthProviderError(
        `github token response missing access_token (error=${tokenJson.error})`,
      );
    }

    // 2) token → /user 拿 id + name + avatar
    const uRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        Accept: "application/vnd.github+json",
      },
    });
    if (!uRes.ok) {
      throw new OAuthProviderError(
        `github /user failed: ${uRes.status} ${await uRes.text()}`,
      );
    }
    const u = (await uRes.json()) as {
      id?: number;
      login?: string;
      name?: string | null;
      avatar_url?: string;
      email?: string | null;
    };
    if (typeof u.id !== "number") {
      throw new OAuthProviderError("github /user missing id");
    }

    // 3) email 可能为 null（用户隐藏）→ 调 /user/emails 找 primary && verified
    let email: string | null = u.email ? u.email.toLowerCase() : null;
    if (!email) {
      const eRes = await fetch("https://api.github.com/user/emails", {
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (eRes.ok) {
        const emails = (await eRes.json()) as Array<{
          email: string;
          primary: boolean;
          verified: boolean;
        }>;
        const primary = emails.find((e) => e.primary && e.verified);
        if (primary) email = primary.email.toLowerCase();
      }
      // 仍拿不到 email 也允许（OAuthService 会按"无邮箱"分支创建账号）
    }

    return {
      providerId: String(u.id),
      email,
      displayName: u.name || u.login || null,
      avatarUrl: u.avatar_url ?? null,
    };
  }
}

// =============================================================================
// Mock (仅 OAUTH_MOCK=true 启用)
// =============================================================================

/**
 * 工作方式：
 *   - buildAuthUrl 返回回 callback 自己的一个测试 URL，state 不变，code = "mock:<email>"
 *   - exchange 直接从 code 解出 email，编一个稳定 providerId（sha1(email) 截断）
 * 这样在没有任何外部 OAuth app 时也能跑全流程：新用户、已绑 Account、邮箱冲突三种分支都能复现。
 */
class MockAdapter implements OAuthProviderAdapter {
  readonly provider = "mock" as const;
  readonly enabled = true;

  buildAuthUrl(state: string, redirectUri: string): string {
    const u = new URL(redirectUri);
    u.searchParams.set("state", state);
    // 默认 code，前端可在 ?as=email@x.com 这一层覆盖（见 controller）
    u.searchParams.set("code", "mock:default@oauth-mock.local");
    return u.toString();
  }

  async exchange(code: string, _redirectUri: string): Promise<OAuthUserInfo> {
    if (!code.startsWith("mock:")) {
      throw new OAuthProviderError("mock provider requires code prefix 'mock:'");
    }
    const email = code.slice(5).toLowerCase();
    if (!email.includes("@")) {
      throw new OAuthProviderError("mock provider code email malformed");
    }
    // 稳定 providerId：同一个 email 多次走 mock 会复用同一个 Account
    const { createHash } = await import("node:crypto");
    const providerId = createHash("sha1").update(email).digest("hex").slice(0, 24);
    return {
      providerId,
      email,
      displayName: email.split("@")[0],
      avatarUrl: null,
    };
  }
}

// =============================================================================
// Registry
// =============================================================================

@Injectable()
export class OAuthProviderRegistry {
  private readonly adapters: Map<OAuthProvider, OAuthProviderAdapter>;
  readonly mockEnabled: boolean;

  constructor(config: ConfigService) {
    this.adapters = new Map();
    this.mockEnabled = config.get<string>("OAUTH_MOCK", "false") === "true";

    this.adapters.set(
      "google",
      new GoogleAdapter(
        config.get<string>("GOOGLE_CLIENT_ID") || null,
        config.get<string>("GOOGLE_CLIENT_SECRET") || null,
      ),
    );
    this.adapters.set(
      "github",
      new GithubAdapter(
        config.get<string>("GITHUB_CLIENT_ID") || null,
        config.get<string>("GITHUB_CLIENT_SECRET") || null,
      ),
    );
    if (this.mockEnabled) {
      this.adapters.set("mock", new MockAdapter());
    }
  }

  /** 取一个 adapter；不存在 / 未配置 / mock 未开 都返 null */
  get(provider: OAuthProvider): OAuthProviderAdapter | null {
    const a = this.adapters.get(provider);
    if (!a || !a.enabled) return null;
    return a;
  }
}
