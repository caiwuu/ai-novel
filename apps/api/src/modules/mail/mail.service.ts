import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import nodemailer, { type Transporter } from "nodemailer";

/**
 * 发信。SMTP 未配置时 enabled=false，调用方据此决定功能是否开放（不假装发送成功）。
 *
 * 环境变量：
 *   SMTP_HOST / SMTP_PORT（默认 587）/ SMTP_SECURE（"true" 走 465 直连 TLS）
 *   SMTP_USER / SMTP_PASS / MAIL_FROM（如 "AI 小说工坊 <no-reply@example.com>"）
 *   MAIL_LOG_ONLY=1：不真发，只把邮件打进日志（本地联调用；生产不要开）
 */
@Injectable()
export class MailService {
  private readonly log = new Logger("MailService");
  private transporter: Transporter | null = null;
  private readonly from: string;
  private readonly logOnly: boolean;

  constructor(private readonly config: ConfigService) {
    this.logOnly = this.config.get<string>("MAIL_LOG_ONLY") === "1";
    const host = this.config.get<string>("SMTP_HOST");
    this.from = this.config.get<string>("MAIL_FROM") || this.config.get<string>("SMTP_USER") || "no-reply@localhost";
    if (host && !this.logOnly) {
      const user = this.config.get<string>("SMTP_USER");
      this.transporter = nodemailer.createTransport({
        host,
        port: Number(this.config.get<string>("SMTP_PORT") ?? 587),
        secure: this.config.get<string>("SMTP_SECURE") === "true",
        auth: user ? { user, pass: this.config.get<string>("SMTP_PASS") ?? "" } : undefined,
      });
    }
  }

  get enabled(): boolean {
    return this.logOnly || this.transporter !== null;
  }

  async send(msg: { to: string; subject: string; text: string; html?: string }): Promise<void> {
    if (this.logOnly) {
      this.log.log(`[MAIL_LOG_ONLY] to=${msg.to} subject=${msg.subject}\n${msg.text}`);
      return;
    }
    if (!this.transporter) throw new Error("SMTP not configured");
    await this.transporter.sendMail({ from: this.from, ...msg });
  }
}
