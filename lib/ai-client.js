/**
 * Multimodal & Reasoning AI client for ClassViva Helper v2.2.2 (Domestic API Focus):
 * - Focuses on domestic direct-connection APIs: Zhipu BigModel (FREE glm-z1-flash + glm-4v-flash),
 *   DeepSeek (deepseek-reasoner / deepseek-chat), SiliconFlow, Aliyun DashScope, Ollama, and custom OpenAI-compatible endpoints.
 */
import {
  DEFAULT_SYSTEM_PROMPT,
  buildSingleQuestionPrompt,
  parseSingleQuestionResponse
} from './prompt-utils.js';

export const PROVIDER_PRESETS = {
  zhipu: {
    label: '智谱 BigModel（强烈推荐·国内免梯·0元免费深度数学推理 glm-z1-flash）',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-z1-flash',
    visionModel: 'glm-4v-flash',
    signupUrl: 'https://open.bigmodel.cn',
    tip: '国内免翻墙 0 元免费！默认选用智谱深度数学推理模型 glm-z1-flash，遇图片题自动切免费 glm-4v-flash。'
  },
  deepseek: {
    label: 'DeepSeek 官方（强烈推荐·国内直连·高数天花板·微信/支付宝充值）',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-reasoner',
    visionModel: '',
    signupUrl: 'https://platform.deepseek.com',
    tip: '高数准确率天花板！默认选用深度思考模型 deepseek-reasoner（也可改 deepseek-chat 更快），微信/支付宝充 5 元够做几千题。'
  },
  siliconflow: {
    label: '硅基流动 SiliconFlow（国内直连·送免费额度·满血 R1/V3 + 看图）',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-R1',
    visionModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    signupUrl: 'https://www.siliconflow.cn',
    tip: '国内免翻墙，新注册送免费额度且支持支付宝充值！默认调满血 DeepSeek-R1，图片题自动切 Qwen2.5-VL。'
  },
  dashscope: {
    label: '阿里云百炼（国内直连·支付宝扫码·送百万Token）',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-max',
    visionModel: 'qwen-vl-max',
    signupUrl: 'https://bailian.console.aliyun.com',
    tip: '直接用支付宝扫码登录，新用户送大量免费额度，通义千问文字+看图全支持。'
  },
  ollama: {
    label: '本地 Ollama（本机离线模型·免 Key）',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-math:7b',
    visionModel: '',
    signupUrl: 'https://ollama.com',
    tip: '在本机运行 Ollama，无需 API Key。'
  },
  custom: {
    label: '自定义国内 OpenAI 兼容接口',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-z1-flash',
    visionModel: 'glm-4v-flash',
    signupUrl: '',
    tip: '支持任意兼容 /chat/completions 的接口地址（记得填到 /v1 或 /v4）。'
  }
};

export const DEFAULT_CONFIG = {
  configVersion: 23,
  preset: 'zhipu',
  protocol: 'openai',
  baseUrl: PROVIDER_PRESETS.zhipu.baseUrl,
  apiKey: '',
  model: PROVIDER_PRESETS.zhipu.model,
  visionModel: PROVIDER_PRESETS.zhipu.visionModel,
  enableVision: true,
  includeExplanation: false,
  autoFillAfterSolve: true,
  triggerPreviewAfterFill: false,
  autoScanOnNavigate: true,
  autoFinalSubmit: true,
  autoNextHomework: false,
  concurrency: 2,
  maxRetries: 2,
  temperature: 0.1
};

export async function loadConfig() {
  const { cvhConfig = {} } = await chrome.storage.local.get('cvhConfig');
  const merged = { ...DEFAULT_CONFIG, ...cvhConfig };

  // Migration <= v2.2.1 -> v2.2.2:
  // 1) Ensure weak glm-4-flash upgrades to glm-z1-flash.
  // 2) Keep autoNextHomework permanently off.
  // 3) If an older removed preset (gemini/chrome_builtin/openrouter) was saved, migrate cleanly to domestic Zhipu default.
  if (!cvhConfig.configVersion || cvhConfig.configVersion < 23) {
    if (
      (merged.preset === 'zhipu' || (merged.baseUrl || '').includes('bigmodel.cn')) &&
      merged.model === 'glm-4-flash'
    ) {
      merged.model = 'glm-z1-flash';
      merged.concurrency = Math.min(Number(merged.concurrency) || 2, 2);
    }
    if (!PROVIDER_PRESETS[merged.preset] || merged.protocol !== 'openai') {
      merged.preset = 'zhipu';
      merged.protocol = 'openai';
      merged.baseUrl = PROVIDER_PRESETS.zhipu.baseUrl;
      merged.model = PROVIDER_PRESETS.zhipu.model;
      merged.visionModel = PROVIDER_PRESETS.zhipu.visionModel;
    }
    merged.configVersion = 23;
    merged.autoFinalSubmit = merged.autoFinalSubmit !== false;
    merged.autoNextHomework = false;
    await chrome.storage.local.set({ cvhConfig: merged });
  }

  return merged;
}

export async function saveConfig(partial) {
  const current = await loadConfig();
  const next = {
    ...current,
    ...partial,
    protocol: 'openai',
    autoNextHomework: false,
    configVersion: 23
  };
  await chrome.storage.local.set({ cvhConfig: next });
  return next;
}

export function isConfigReady(cfg) {
  if (!cfg) return false;
  return Boolean(cfg.apiKey?.trim()) || /localhost|127\.0\.0\.1/.test(cfg.baseUrl || '');
}

function trimTrailingSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function pickVisionModelForOpenAI(config) {
  const explicitVision = (config.visionModel || '').trim();
  if (explicitVision) return explicitVision;
  const presetVision = PROVIDER_PRESETS[config.preset]?.visionModel;
  if (presetVision) return presetVision;
  return config.model.trim();
}

function modelLikelySupportsVision(modelName) {
  return /vl|vision|4v|gpt-4o|gpt-4\.1|pixtral|omni/i.test(String(modelName || ''));
}

function isReasoningModel(modelName) {
  return /o1|o3|o4|reasoner|deepseek-r1|glm-z1|qwq/i.test(String(modelName || ''));
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class RetryableApiError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

async function callOpenAICompatible(config, userPrompt, images = [], signal) {
  const base = trimTrailingSlash(config.baseUrl);
  if (!base) throw new RetryableApiError('请先在设置中填写 API Base URL。', false);
  if (!config.apiKey && !base.includes('localhost') && !base.includes('127.0.0.1')) {
    throw new RetryableApiError('请先在「AI设置」里填写 API Key。', false);
  }

  const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey.trim()}`;
  }

  const hasImages = Boolean(config.enableVision !== false && images.length > 0);
  const chosenModel = hasImages ? pickVisionModelForOpenAI(config) : config.model.trim();
  const attachImages = hasImages && modelLikelySupportsVision(chosenModel);

  const userContent = attachImages
    ? [
        { type: 'text', text: userPrompt },
        ...images.slice(0, 4).map((img) => ({
          type: 'image_url',
          image_url: { url: img.dataUrl }
        }))
      ]
    : userPrompt;

  const body = {
    model: chosenModel,
    messages: [
      { role: 'system', content: DEFAULT_SYSTEM_PROMPT },
      { role: 'user', content: userContent }
    ]
  };

  if (isReasoningModel(chosenModel)) {
    // Ensure reasoning models have plenty of output token budget for both <think> and final JSON
    body.max_tokens = 4096;
  } else {
    body.temperature = Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 0.1;
    body.max_tokens = 2048;
  }

  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new RetryableApiError(`网络请求失败：${err?.message || String(err)}`, true);
  }

  // Fallback 1: if vision model returned 400/404, retry text-only
  if (!res.ok && attachImages && (res.status === 400 || res.status === 404)) {
    return await callOpenAICompatible({ ...config, enableVision: false }, userPrompt, [], signal);
  }

  // Fallback 2: if Zhipu glm-z1-flash returns 400/404/429, fall back once to glm-4.5-flash
  if (
    !res.ok &&
    chosenModel === 'glm-z1-flash' &&
    base.includes('bigmodel.cn') &&
    (res.status === 400 || res.status === 404 || res.status === 429)
  ) {
    return await callOpenAICompatible(
      { ...config, model: 'glm-4.5-flash' },
      userPrompt,
      images,
      signal
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const retryable = res.status === 429 || res.status >= 500;
    throw new RetryableApiError(
      `API 请求失败 (HTTP ${res.status}): ${errText.slice(0, 220) || res.statusText}`,
      retryable
    );
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new RetryableApiError('API 返回结构中未包含有效内容。', true);
  }
  return content;
}

export async function solveQuestionWithAI(question, config, signal) {
  const maxRetries = Math.max(0, Math.min(3, Number(config.maxRetries ?? 2)));
  const expectedInputs = question.inputs || [];
  const slotKeys = expectedInputs.map((inp) => inp.slotKey);
  const images = Array.isArray(question.images) ? question.images : [];
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let userPrompt = buildSingleQuestionPrompt(question, Boolean(config.includeExplanation));
    if (attempt > 0) {
      userPrompt += `\n\n注意：上一次回复格式不完整，请在算完后务必以 \`\`\`json 代码块输出包含 ${slotKeys.join(', ')} 的 JSON 对象！`;
    }

    try {
      const raw = await callOpenAICompatible(config, userPrompt, images, signal);

      const parsed = parseSingleQuestionResponse(raw, expectedInputs);
      if (Object.keys(parsed.answers).length === 0) {
        throw new RetryableApiError(
          `AI 返回中未匹配到字段 (${slotKeys.join(', ')})。`,
          true
        );
      }

      return {
        ...parsed,
        raw,
        attempts: attempt + 1
      };
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      lastError = err;
      const canRetry = err instanceof RetryableApiError ? err.retryable : true;
      if (!canRetry || attempt === maxRetries) {
        throw err;
      }
      await sleep(1100 * (attempt + 1), signal);
    }
  }

  throw lastError || new Error('求解失败');
}

export async function runWithConcurrency(items, limit, worker, signal) {
  const maxWorkers = Math.max(1, Math.min(Number(limit) || 1, items.length || 1));
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      await worker(items[idx], idx);
    }
  }

  const runners = Array.from({ length: maxWorkers }, () => runWorker());
  await Promise.all(runners);
}

export async function testApiConnection(config) {
  const probeQuestion = {
    id: 'TEST',
    title: '连接测试',
    text: '计算定积分 $\\int_0^1 2x\\,dx =$ [[INPUT_1]]',
    inputs: [{ slotKey: 'INPUT_1', kind: 'text' }]
  };
  const result = await solveQuestionWithAI(probeQuestion, { ...config, maxRetries: 0 });
  return result.answers.INPUT_1;
}
