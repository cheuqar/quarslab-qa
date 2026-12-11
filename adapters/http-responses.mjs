import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const watchdogMs = 20 * 60 * 1000;
const maximumEventCharacters = 8 * 1024 * 1024;
const terminalTypes = new Set(['response.completed', 'response.incomplete', 'response.failed', 'error']);
const loopback = new Set(['127.0.0.1', '[::1]', 'localhost']);

function error(code, message) {
  return Object.assign(new Error(message), { code, modelError: true });
}

export function httpDestination(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw error('endpoint_config', 'Enter the full Responses API URL.');
  }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname))) ||
      url.username || url.password || url.href.includes('?') || url.href.includes('#') ||
      !url.pathname.endsWith('/responses') || url.href.length > 500) {
    throw error('endpoint_config', 'Enter an HTTPS Responses API URL without credentials, query parameters, or a fragment. Loopback endpoints may use HTTP.');
  }
  if (url.hostname.replace(/\.$/u, '') === 'opencode.ai') {
    throw error('endpoint_config', 'Use the OpenCode Go settings to connect to OpenCode.');
  }
  return url.href;
}

function modelName(value) {
  if (typeof value !== 'string' || !/^[\w./:-]{1,160}$/u.test(value)) {
    throw error('endpoint_config', 'Enter a valid model name.');
  }
  return value;
}

export function credential(value) {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,4096}$/u.test(value.trim())) {
    throw error('endpoint_config', 'Check that the credential is complete and contains no spaces or line breaks.');
  }
  return value.trim();
}

function usageFrom(result) {
  const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const usage = {
    inputTokens: tokens(result?.usage?.input_tokens),
    outputTokens: tokens(result?.usage?.output_tokens),
    totalTokens: tokens(result?.usage?.total_tokens),
    cachedInputTokens: tokens(result?.usage?.input_tokens_details?.cached_tokens),
    reasoningTokens: tokens(result?.usage?.output_tokens_details?.reasoning_tokens),
  };
  return Object.values(usage).some(value => value !== null) ? usage : null;
}

async function readTerminal(body, hash) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for await (const bytes of body) {
    hash.update(bytes);
    pending += decoder.decode(bytes, { stream: true });
    let separator;
    while ((separator = /\r?\n\r?\n|\r\r/u.exec(pending))) {
      if (separator.index > maximumEventCharacters) {
        throw error('endpoint_protocol', 'A model stream event exceeded the supported size.');
      }
      const data = pending.slice(0, separator.index).split(/\r\n|[\r\n]/u)
        .filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      pending = pending.slice(separator.index + separator[0].length);
      if (!data || data.trim() === '[DONE]') continue;
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        throw error('endpoint_protocol', 'The model stream did not return a valid event.');
      }
      if (terminalTypes.has(event?.type)) return event;
    }
    if (pending.length > maximumEventCharacters) {
      throw error('endpoint_protocol', 'A model stream event exceeded the supported size.');
    }
  }
  return null;
}

function textOutput(output) {
  if (!Array.isArray(output)) throw error('endpoint_protocol', 'The final model stream event had no output.');
  const messages = output.filter(item => item?.type !== 'reasoning');
  if (messages.some(item => item?.type !== 'message' || !Array.isArray(item.content) ||
      item.content.some(part => part?.type !== 'output_text' || typeof part.text !== 'string'))) {
    throw error('endpoint_unsupported', 'This connection accepts plain text responses. The endpoint returned a tool call or refusal.');
  }
  const text = messages.flatMap(item => item.content.map(part => part.text)).join('\n');
  if (!text.trim()) throw error('endpoint_empty', 'The model finished the request without a text response.');
  return text;
}

export function createHttpModel({ endpoint, model, apiKey, apiKeyFile }) {
  const destination = httpDestination(endpoint);
  const requestedModel = modelName(model);
  const key = apiKey !== undefined ? credential(apiKey) : undefined;
  if (key && apiKeyFile) throw error('endpoint_config', 'Use a single credential source.');
  if (key && (destination.includes(key) || requestedModel.includes(key))) {
    throw error('endpoint_config', 'The endpoint URL or model name contains the credential.');
  }
  const details = { provider: 'http-responses', model: requestedModel, endpoint: destination };

  return {
    details,
    async complete({ role, sessionId, messages, signal, checkAuthority }) {
      const start = Date.now();
      const receipt = {
        ...details, role, sessionId, transport: 'openai-responses-sse', fallback: false,
        status: 'unavailable', usage: null, usageStatus: 'not_sent', costStatus: 'not_sent',
        startedAt: new Date(start).toISOString(),
      };
      let sent = false;
      try {
        signal?.throwIfAborted();
        let secret = key;
        if (apiKeyFile) {
          try {
            secret = credential(await readFile(apiKeyFile, 'utf8'));
          } catch {
            throw error('credential_unavailable', 'The configured model credential could not be read.');
          }
          signal?.throwIfAborted();
        }
        if (secret && (destination.includes(secret) || requestedModel.includes(secret))) {
          throw error('endpoint_config', 'The endpoint URL or model name contains the credential.');
        }
        const watchdog = AbortSignal.timeout(watchdogMs);
        const body = JSON.stringify({ model: requestedModel, stream: true, store: false, input: messages });
        receipt.requestSha256 = createHash('sha256').update(body).digest('hex');
        checkAuthority?.();
        sent = true;
        receipt.usageStatus = 'unknown';
        receipt.costStatus = 'not_reported';
        const response = await fetch(destination, {
          method: 'POST', redirect: 'manual',
          signal: signal ? AbortSignal.any([signal, watchdog]) : watchdog,
          headers: { accept: 'text/event-stream', 'content-type': 'application/json',
            ...(secret ? { authorization: 'Bearer ' + secret } : {}) },
          body,
        });
        receipt.httpStatus = response.status;
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          throw error('endpoint_redirect', 'The model endpoint redirected the request. Verify and enter the final URL.');
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw error('endpoint_http', 'The model endpoint returned HTTP ' + response.status + '.');
        }
        if (!/^text\/event-stream(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '') || !response.body) {
          await response.body?.cancel();
          throw error('endpoint_unsupported', 'The endpoint did not return a Responses API event stream.');
        }
        const hash = createHash('sha256');
        const terminal = await readTerminal(response.body, hash);
        receipt.responseSha256 = hash.digest('hex');
        receipt.terminal = terminal?.type ?? null;
        const result = terminal?.response;
        receipt.usage = usageFrom(result);
        if (receipt.usage) receipt.usageStatus = 'reported';
        if (result?.model === requestedModel) receipt.upstreamModel = requestedModel;
        if (terminal?.type !== 'response.completed' || result?.status !== 'completed') {
          throw error('endpoint_incomplete', 'The model did not finish the request. Check your usage with the provider.');
        }
        if (!receipt.upstreamModel) {
          throw error('endpoint_model_mismatch', 'The response named a different model from the one you confirmed.');
        }
        const text = textOutput(result.output);
        if (secret && text.includes(secret)) throw error('endpoint_secret_echo', 'The endpoint echoed the credential. Check the service before reconnecting.');
        receipt.status = 'ok';
        return { text, receipt };
      } catch (caught) {
        if (!sent && caught?.code === 'decision_unavailable') throw Object.assign(caught, { receipt });
        const safe = caught?.modelError ? caught : signal?.aborted ?
          error('cancelled', 'The model request was stopped. If it was sent, check your usage with the provider.') :
          error('endpoint_transport', 'The connection or response stream was interrupted. Check your usage with the provider.');
        receipt.status = sent ? 'failed' : 'unavailable';
        receipt.error = { code: safe.code, message: safe.message };
        throw Object.assign(safe, { receipt });
      } finally {
        receipt.elapsedMs = Date.now() - start;
      }
    },
  };
}
