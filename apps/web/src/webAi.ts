// The Light AI in the browser, the same as SamalaCare's: Gemma 3 1B running on this computer's
// graphics chip (WebGPU), through Google's MediaPipe GenAI. Downloaded once from the PlanAhead
// server and kept in the browser's storage, so it works with no internet afterwards.
// Nothing you say leaves the computer.
import type { OnDeviceAi } from '@planahead/core';

const CACHE = 'planahead-ai-v1';
const MODEL_PATH = '/models/planahead-model-web.task';

type Llm = { generateResponse(q: string): Promise<string>; close(): void };
type Gpu = { requestAdapter(): Promise<unknown | null> };

export function makeWebAi(server: string): OnDeviceAi | undefined {
  if (typeof window === 'undefined' || !('caches' in window)) return undefined;
  const url = server.replace(/\/+$/, '') + MODEL_PATH;
  let downloading = false;
  let loading: Promise<Llm> | null = null;

  const cached = async () => (await caches.open(CACHE)).match(url);

  const load = () => {
    if (!loading) {
      loading = (async () => {
        const res = await cached();
        if (!res?.body) throw new Error('The Light AI is not downloaded yet.');
        const { FilesetResolver, LlmInference } = await import('@mediapipe/tasks-genai');
        const files = await FilesetResolver.forGenAiTasks('/mediapipe-genai');
        return (await LlmInference.createFromOptions(files, {
          baseOptions: { modelAssetBuffer: res.body.getReader() },
          maxTokens: 2048,
          topK: 1,
          temperature: 0.1,
          randomSeed: 1,
        })) as unknown as Llm;
      })();
      loading.catch(() => { loading = null; });
    }
    return loading;
  };

  return {
    downloadLabel: 'about 700 MB',
    async supported() {
      const gpu = (navigator as unknown as { gpu?: Gpu }).gpu;
      const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null;
      if (!adapter)
        return { ok: false, reason: 'This browser cannot run the Light AI (it needs WebGPU, in Chrome or Edge on a computer). Talk still works: it is understood by the built-in reader.' };
      const est = await navigator.storage?.estimate?.().catch(() => undefined);
      if (est?.quota !== undefined && est.quota - (est.usage ?? 0) < 1.2e9)
        return { ok: false, reason: 'There is not enough free space in this browser for the Light AI (it needs about 1 GB). Talk still works with the built-in reader.' };
      return { ok: true };
    },
    async status() {
      if (downloading) return 'downloading';
      return (await cached()) ? 'ready' : 'missing';
    },
    async download(_server, onProgress) {
      downloading = true;
      try {
        await navigator.storage?.persist?.().catch(() => false);
        const res = await fetch(url);
        if (!res.ok || !res.body) throw new Error('The AI file is not on the server yet. See "The Light AI model for Talk" in the deployment guide.');
        const total = Number(res.headers.get('content-length') ?? 0);
        const [forCache, forCount] = res.body.tee();
        const saving = (await caches.open(CACHE)).put(url, new Response(forCache, { headers: res.headers }));
        const reader = forCount.getReader();
        let got = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          got += value.byteLength;
          if (total) onProgress(got / total);
        }
        await saving;
      } catch (e) {
        await (await caches.open(CACHE)).delete(url).catch(() => false);
        throw e instanceof Error ? e : new Error('Download failed. Please try again.');
      } finally {
        downloading = false;
      }
    },
    async remove() {
      const llm = await loading?.catch(() => null);
      llm?.close();
      loading = null;
      await (await caches.open(CACHE)).delete(url);
    },
    async generate(prompt) {
      const llm = await load();
      // Gemma's chat format.
      return llm.generateResponse(`<start_of_turn>user\n${prompt}<end_of_turn>\n<start_of_turn>model\n`);
    },
    warmUp() {
      cached().then((r) => { if (r) load().catch(() => undefined); }).catch(() => undefined);
    },
  };
}
