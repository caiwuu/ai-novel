import { Controller, Get } from "@nestjs/common";
import { Public } from "../../common/tenant.guard";
import { OpsService } from "./ops.service";

/**
 * 公开站点信息接口：仅返回全站公告、站点名、是否开放注册，不泄露任何后台路径或内部配置。
 */
@Public()
@Controller("site")
export class SitePublicController {
  constructor(private readonly ops: OpsService) {}

  @Get("public")
  async getPublic() {
    const s = await this.ops.getSiteSettings();
    return {
      siteName: s.siteName,
      announcement: s.announcement,
      registrationEnabled: s.registrationEnabled,
    };
  }
}
