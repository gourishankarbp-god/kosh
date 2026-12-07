// Runs the on-device model off the page's main thread (WebLLM). Nothing here talks to any server except
// the one-time model download from Hugging Face, which WebLLM keeps in the browser's cache.
import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm'
const handler = new WebWorkerMLCEngineHandler()
self.onmessage = (msg: MessageEvent) => handler.onmessage(msg)
