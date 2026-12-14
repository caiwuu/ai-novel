import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import {
  ERROR_CODES,
  type ErrorCode,
  type ErrorResponse,
} from "@ai-novel/shared";

/**
 * 把所有异常归一成 §0.4 规范：
 * { error: { code, message, details? } }
 */
@Catch()
export class GlobalErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: ErrorCode = ERROR_CODES.INTERNAL_ERROR;
    let message = "Internal server error";
    let details: Record<string, unknown> | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();

      let codeFromResponse = false;
      if (typeof r === "string") {
        message = r;
      } else if (typeof r === "object" && r !== null) {
        const obj = r as Record<string, unknown>;
        // 已经是规范格式
        if (obj.error && typeof obj.error === "object") {
          const e = obj.error as Record<string, unknown>;
          if (e.code) {
            code = e.code as ErrorCode;
            codeFromResponse = true;
          }
          if (e.message) message = e.message as string;
          if (e.details) details = e.details as Record<string, unknown>;
        } else {
          message =
            (obj.message as string | undefined) ??
            (obj.error as string | undefined) ??
            message;
          // ValidationPipe 抛的格式
          if (Array.isArray(obj.message)) {
            code = ERROR_CODES.VALIDATION_FAILED;
            codeFromResponse = true;
            details = { issues: obj.message };
            message = "Validation failed";
          } else if (typeof obj.code === "string") {
            // 平铺格式 { code, message, details? }（部分 service 的历史写法）——
            // 同样归一，避免业务 code 被吞成 INTERNAL_ERROR
            code = obj.code as ErrorCode;
            codeFromResponse = true;
            if (obj.details && typeof obj.details === "object") {
              details = obj.details as Record<string, unknown>;
            }
          }
        }
      }
      // 业务层没显式给 code 时按 status 兜底；显式给了就别覆盖
      // （比如 INVALID_CREDENTIALS / TOKEN_EXPIRED 都是 401，但 code 不该被吞）
      if (!codeFromResponse) {
        if (status === 401) code = ERROR_CODES.UNAUTHORIZED;
        else if (status === 403) code = ERROR_CODES.FORBIDDEN;
        else if (status === 400) code = ERROR_CODES.VALIDATION_FAILED;
        else if (status === 413) code = ERROR_CODES.PAYLOAD_TOO_LARGE;
        // 之前路径写错（Cannot GET …）会以 404 + INTERNAL_ERROR 返回，像服务器崩了
        else if (status === 404) code = ERROR_CODES.NOT_FOUND;
        else if (status === 429) code = ERROR_CODES.RATE_LIMITED;
      }
    } else if (exception instanceof Error) {
      // body-parser 系错误（PayloadTooLargeError / entity.parse.failed 等）：
      // 是普通 Error 但带 status / statusCode，按其语义返回而不是 500
      const anyErr = exception as Error & { status?: number; statusCode?: number; type?: string; code?: string };
      const httpStatus = anyErr.status ?? anyErr.statusCode;
      const ctorName = exception.constructor?.name ?? "";
      if (httpStatus === 413) {
        status = 413;
        code = ERROR_CODES.PAYLOAD_TOO_LARGE;
        message = "Request body too large (limit 10mb)";
      } else if (
        httpStatus === 400 &&
        (anyErr.type?.startsWith("entity.") || exception instanceof SyntaxError)
      ) {
        status = 400;
        code = ERROR_CODES.VALIDATION_FAILED;
        message = "Malformed JSON body";
      } else if (ctorName.startsWith("PrismaClient")) {
        // 未被业务层处理的 Prisma 错误：绝不透传 message（含源码路径与调用栈）。
        // P2025 = 记录不存在 → 404；P2002 = 唯一冲突 → 409；
        // 其余（非法输入如 NUL 字节 / validation）按 400 归一。
        this.logger.warn(`[prisma] ${anyErr.code ?? ctorName}: ${exception.message.split("\n").pop()}`);
        if (anyErr.code === "P2025") {
          status = 404;
          code = ERROR_CODES.INTERNAL_ERROR;
          message = "Resource not found";
        } else if (anyErr.code === "P2002") {
          status = 409;
          code = ERROR_CODES.INTERNAL_ERROR;
          message = "Resource conflict";
        } else {
          status = 400;
          code = ERROR_CODES.VALIDATION_FAILED;
          message = "Invalid request parameters";
        }
      } else {
        message = exception.message;
        this.logger.error(exception.stack);
      }
    } else {
      this.logger.error(`Unknown exception: ${String(exception)}`);
    }

    const body: ErrorResponse = { error: { code, message, ...(details && { details }) } };
    if (status >= 500) {
      this.logger.error(`[${req.method} ${req.url}] ${code} ${message}`);
    }
    res.status(status).json(body);
  }
}
