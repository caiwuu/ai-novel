import { PrismaClient } from "@prisma/client";

let cached: PrismaClient | null = null;

export function getPrisma(): PrismaClient {
  if (!cached) {
    cached = new PrismaClient({ log: ["warn", "error"] });
  }
  return cached;
}
