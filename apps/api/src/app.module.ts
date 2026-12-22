import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { PrismaModule } from "./prisma/prisma.module";
import { TenantGuard } from "./common/tenant.guard";
import { TenantInterceptorModule } from "./common/tenant.module";
import { HealthModule } from "./modules/health/health.module";
import { AuthModule } from "./modules/auth/auth.module";
import { MailModule } from "./modules/mail/mail.module";
import { WorksModule } from "./modules/works/works.module";
import { DashboardModule } from "./modules/dashboard/dashboard.module";
import { ChaptersModule } from "./modules/chapters/chapters.module";
import { VolumesModule } from "./modules/volumes/volumes.module";
import { UsageModule } from "./modules/usage/usage.module";
import { OnboardingModule } from "./modules/onboarding/onboarding.module";
import { CharactersModule } from "./modules/characters/characters.module";
import { WorldEntriesModule } from "./modules/world-entries/world-entries.module";
import { ForeshadowsModule } from "./modules/foreshadows/foreshadows.module";
import { AiTasksModule } from "./modules/ai-tasks/ai-tasks.module";
import { IssuesModule } from "./modules/issues/issues.module";
import { ExportsModule } from "./modules/exports/exports.module";
import { NotificationsModule } from "./modules/notifications/notifications.module";
import { SettingsModule } from "./modules/settings/settings.module";
import { QuotaModule } from "./modules/quota/quota.module";
import { AiHistoryModule } from "./modules/ai-history/ai-history.module";
import { WorkStatsModule } from "./modules/work-stats/work-stats.module";
import { CrossCharacterModule } from "./modules/cross-character/cross-character.module";
import { CrossWorldModule } from "./modules/cross-world/cross-world.module";
import { InspirationsModule } from "./modules/inspirations/inspirations.module";
import { MaterialsModule } from "./modules/materials/materials.module";
import { ToolsModule } from "./modules/tools/tools.module";
import { SearchModule } from "./modules/search/search.module";
import { BackupModule } from "./modules/backup/backup.module";
import { BillingModule } from "./modules/billing/billing.module";
import { ImpactModule } from "./modules/impact/impact.module";
import { OpsModule } from "./modules/ops/ops.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [".env.local", ".env"],
    }),
    PrismaModule,
    TenantInterceptorModule,
    HealthModule,
    MailModule,
    AuthModule,
    WorksModule,
    DashboardModule,
    ChaptersModule,
    VolumesModule,
    UsageModule,
    OnboardingModule,
    CharactersModule,
    WorldEntriesModule,
    ForeshadowsModule,
    AiTasksModule,
    IssuesModule,
    ExportsModule,
    NotificationsModule,
    SettingsModule,
    QuotaModule,
    AiHistoryModule,
    WorkStatsModule,
    CrossCharacterModule,
    CrossWorldModule,
    InspirationsModule,
    MaterialsModule,
    ToolsModule,
    SearchModule,
    BackupModule,
    BillingModule,
    ImpactModule,
    OpsModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: TenantGuard,
    },
  ],
})
export class AppModule {}
