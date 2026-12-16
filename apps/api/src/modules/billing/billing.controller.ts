import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { IsString } from "class-validator";
import type { Request, Response } from "express";
import { Public } from "../../common/tenant.guard";
import { getTenant } from "../../common/tenant-context";
import { BillingService } from "./billing.service";

class CreateOrderDto {
  @IsString()
  planCode!: string;
}

@Controller("billing")
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  /** 获取套餐列表 + 当前用户会员状态 + 支付是否开启 */
  @Get("catalog")
  async getCatalog(@Req() req: Request) {
    const { userId } = getTenant(req);
    return this.billing.getPublicCatalog(userId);
  }

  /** 创建支付宝当面付扫码订单 */
  @Post("orders")
  async createOrder(@Req() req: Request, @Body() dto: CreateOrderDto) {
    const { userId } = getTenant(req);
    return this.billing.createOrder(userId, dto.planCode);
  }

  /** 我的订单列表 */
  @Get("orders")
  async listOrders(@Req() req: Request) {
    const { userId } = getTenant(req);
    return this.billing.listUserOrders(userId);
  }

  /** 查询单个订单状态（pending 时会主动向支付宝查单并触发入账） */
  @Get("orders/:outTradeNo")
  async queryOrder(@Req() req: Request, @Param("outTradeNo") outTradeNo: string) {
    const { userId } = getTenant(req);
    return this.billing.queryOrder(userId, outTradeNo, false);
  }

  /**
   * 支付宝异步通知回调（免登录，靠 RSA2 验签）。
   * 必须返回纯文本 "success"，否则支付宝会按阶梯间隔持续重试。
   * 直接读 req.body 避免全局 ValidationPipe 拒绝支付宝动态表单字段。
   */
  @Public()
  @Post("alipay/notify")
  @HttpCode(200)
  async alipayNotify(@Req() req: Request, @Res() res: Response) {
    const form = (req.body && typeof req.body === "object"
      ? req.body
      : {}) as Record<string, string | undefined>;
    const result = await this.billing.handleAlipayNotify(form);
    res.type("text/plain").send(result);
  }
}
