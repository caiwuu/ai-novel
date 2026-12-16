import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AuthController } from "./auth.controller";
import { AuthGuardService } from "./auth-guard.service";
import { AuthService } from "./auth.service";
import { JwtAuthService } from "./jwt.service";
import { OAuthController } from "./oauth/oauth.controller";
import { OAuthService } from "./oauth/oauth.service";
import { OAuthProviderRegistry } from "./oauth/providers";

/**
 * M6.1 + M6.2 鉴权模块。
 *
 * 标 @Global 是为了让 TenantGuard（注册在 AppModule providers 里）
 * 能直接注入 JwtAuthService 解析 access token cookie。
 */
@Global()
@Module({
  imports: [ConfigModule],
  controllers: [AuthController, OAuthController],
  providers: [AuthService, AuthGuardService, JwtAuthService, OAuthService, OAuthProviderRegistry],
  exports: [JwtAuthService, AuthGuardService],
})
export class AuthModule {}
