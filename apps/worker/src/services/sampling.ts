/**
 * 用户级采样参数。
 *
 * 为什么温度是"偏移"而不是"绝对值"：
 * 每个任务的基准温度是刻意分档的——体检 0.2 要的是判断稳定，金句 0.95 要的是发散。
 * 如果把设置里的温度直接当绝对值下发，用户为了写得放飞把它调到 1.0，
 * 体检和摘要会跟着一起放飞，开始编造正文里没有的情节。
 * 所以这里只允许一个偏移量，并且只叠加到创作类任务上。
 */
import { getPrisma } from "../db";

export interface SamplingPrefs {
  temperatureOffset: number;
  topP: number | null;
  frequencyPenalty: number;
  presencePenalty: number;
}

export const DEFAULT_SAMPLING: SamplingPrefs = {
  temperatureOffset: 0,
  topP: null,
  frequencyPenalty: 0,
  presencePenalty: 0,
};

/**
 * 任务分档：
 * - `analysis`：体检 / 摘要 / digest / 一致性。用户偏好一律不生效，基准温度就是它该有的温度。
 * - `creative_json`：灵感候选、多版本续写、建书引导。只吃温度偏移；
 *   penalty 会干扰 JSON 结构（重复的键名被惩罚），不下发。
 * - `creative_text`：续写 / 改写 / 润色。温度偏移 + top_p + 两个 penalty 全都下发。
 */
export type SamplingMode = "analysis" | "creative_json" | "creative_text";

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { at: number; prefs: SamplingPrefs }>();

export async function loadSampling(userId: string): Promise<SamplingPrefs> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.prefs;
  try {
    const row = await getPrisma().userSettings.findUnique({
      where: { userId },
      select: {
        aiTemperatureOffset: true,
        aiTopP: true,
        aiFrequencyPenalty: true,
        aiPresencePenalty: true,
      },
    });
    const prefs: SamplingPrefs = row
      ? {
          temperatureOffset: row.aiTemperatureOffset,
          topP: row.aiTopP,
          frequencyPenalty: row.aiFrequencyPenalty,
          presencePenalty: row.aiPresencePenalty,
        }
      : DEFAULT_SAMPLING;
    cache.set(userId, { at: Date.now(), prefs });
    return prefs;
  } catch {
    // 读设置失败不该让任务挂掉，退回默认即可
    return DEFAULT_SAMPLING;
  }
}

/** 温度硬边界：低于 0.1 输出会僵，高于 1.4 中文开始出病句和错字。 */
const TEMP_MIN = 0.1;
const TEMP_MAX = 1.4;

export function applySampling<
  T extends {
    temperature: number;
    topP?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
  },
>(built: T, prefs: SamplingPrefs, mode: SamplingMode): T {
  if (mode === "analysis") return built;

  // 保留两位：0.95 + 0.35 的浮点误差会得到 1.2999999999999998，下发这种值很难看
  const temperature =
    Math.round(
      clamp(built.temperature + prefs.temperatureOffset, TEMP_MIN, TEMP_MAX) *
        100,
    ) / 100;
  if (mode === "creative_json") {
    return { ...built, temperature };
  }
  return {
    ...built,
    temperature,
    ...(prefs.topP != null ? { topP: prefs.topP } : {}),
    ...(prefs.frequencyPenalty ? { frequencyPenalty: prefs.frequencyPenalty } : {}),
    ...(prefs.presencePenalty ? { presencePenalty: prefs.presencePenalty } : {}),
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
