import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ENDPOINT = 'https://opencode.ai/inference/go/openai/v1/responses';
const MODEL = 'deepseek-v4.1-flash';
export const goDetails = Object.freeze({ provider: 'opencode-go', model: MODEL, endpoint: ENDPOINT });
const SUBSCRIPTION_SOURCES = new Set(['go', 'go-plus', 'go-teams']);
const TRANSPORT_WATCHDOG_MS = 20 * 60 * 1000;

class GoError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Extracted from the pinned Console authentication route in the Operator.
export async function verifyOpenCodeCli(filename, sha256) {
  if (!path.isAbsolute(filename ?? '') || !/^[a-f0-9]{64}$/.test(sha256 ?? '')
      || await realpath(filename) !== filename || !(await stat(filename)).isFile()
      || createHash('sha256').update(await readFile(filename)).digest('hex') !== sha256) {
    throw new GoError('credential_unavailable', 'The configured OpenCode CLI does not match its pin.');
  }
  await access(filename, constants.X_OK);
}

async function readConsoleCredential(filename, sha256) {
  try {
    await verifyOpenCodeCli(filename, sha256);
    const args = ['auth', 'export', 'OpenCode Console'];
    const options = { encoding: 'utf8', timeout: 30_000, maxBuffer: 200_000 };
    const { stdout } = await run(filename, [...args, '--standalone'], options).catch(error => {
      // Older CLIs may accept auth export but reject this flag before reading credentials.
      if (error.code === 1 && /^\s*(?:unrecognized|unknown) (?:flag|option|argument):\s+(?:--)?standalone\b/imu.test(error.stderr ?? '')) {
        return run(filename, args, options);
      }
      throw error;
    });
    const rows = JSON.parse(stdout);
    const active = Array.isArray(rows) ? rows.filter(row => row.active === true) : [];
    const credential = active.length === 1 ? active[0].value : null;
    if (credential?.type === 'oauth' && typeof credential.access === 'string' && credential.access
        && Number.isFinite(credential.expires) && credential.expires > Date.now()) {
      return credential.access;
    }
  } catch (error) {
    if (error instanceof GoError) throw error;
  }
  throw new GoError('credential_unavailable', 'The active OpenCode Console credential is unavailable or expired.');
}

function terminalResponse(raw) {
  let terminal;
  const receivedModels = new Set();
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const value = line.slice(5).trim();
    if (!value || value === '[DONE]') continue;
    const event = JSON.parse(value);
    if (event.response?.model) receivedModels.add(event.response.model);
    if (['response.completed', 'response.failed', 'response.incomplete'].includes(event.type)) {
      terminal = event;
    }
  }
  return { terminal, receivedModels };
}

function receiptUsage(response) {
  const usage = response?.usage;
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens ?? null,
    outputTokens: usage.output_tokens ?? null,
    totalTokens: usage.total_tokens ?? null,
    cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? null,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? null
  };
}

function answerText(response) {
  return (response.output ?? [])
    .filter(item => item.type === 'message')
    .flatMap(item => item.content ?? [])
    .filter(part => part.type === 'output_text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
}

export function createGoModel({ apiKey, apiKeyFile, cli, cliSha256 } = {}) {
  if ([apiKey, apiKeyFile, cli].filter(Boolean).length > 1) {
    throw new Error('Choose one OpenCode Go credential source.');
  }
  if (!apiKey && !apiKeyFile && !cli) return undefined;

  return {
    details: goDetails,
    async complete({ role, sessionId, messages, signal, checkAuthority }) {
      const start = Date.now();
      const receipt = {
        provider: 'opencode-go', model: MODEL, endpoint: ENDPOINT, role, sessionId,
        transport: 'openai-responses-sse', fallback: false,
        status: 'unavailable', usage: null, billingSource: null,
        usageStatus: 'not_sent', costStatus: 'not_sent', startedAt: new Date(start).toISOString()
      };
      let sent = false;
      try {
        const secret = cli
          ? await readConsoleCredential(cli, cliSha256)
          : (apiKey || await readFile(apiKeyFile, 'utf8')).trim();
        if (!secret) throw new GoError('credential_unavailable', 'The configured OpenCode Go credential is empty.');
        signal?.throwIfAborted();
        const watchdog = AbortSignal.timeout(TRANSPORT_WATCHDOG_MS);
        const requestSignal = signal ? AbortSignal.any([signal, watchdog]) : watchdog;
        const wire = JSON.stringify({
          model: MODEL, stream: true, store: false, reasoning: { effort: 'high' }, input: messages
        });
        receipt.requestSha256 = createHash('sha256').update(wire).digest('hex');
        checkAuthority?.();
        sent = true;
        receipt.usageStatus = 'unknown';
        receipt.costStatus = 'unconfirmed';
        const response = await fetch(ENDPOINT, {
          method: 'POST',
          redirect: 'error',
          signal: requestSignal,
          headers: {
            authorization: 'Bearer ' + secret,
            'content-type': 'application/json',
            accept: 'text/event-stream',
            'user-agent': 'quarslab-qa/0.2.0',
            'x-opencode-session': sessionId
          },
          body: wire
        });
        receipt.httpStatus = response.status;
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 401 || response.status === 403) {
            throw new GoError('go_access', 'OpenCode Go refused authentication or entitlement.');
          }
          if (response.status === 429) {
            throw new GoError('go_limited', 'OpenCode Go returned a rate or allowance limit.');
          }
          throw new GoError('go_http', 'OpenCode Go returned HTTP ' + response.status + '.');
        }
        const raw = await response.text();
        receipt.responseSha256 = createHash('sha256').update(raw).digest('hex');
        const { terminal, receivedModels } = terminalResponse(raw);
        const result = terminal?.response;
        const billing = result?.usage?.opencode ?? result?.opencode;
        receipt.requestId = result?.id ?? response.headers.get('x-request-id');
        receipt.terminal = terminal?.type ?? null;
        receipt.upstreamModel = result?.model ?? null;
        receipt.billingSource = typeof billing?.billing_source === 'string' ? billing.billing_source : null;
        receipt.allowance = typeof billing?.allowance === 'number' ? billing.allowance : null;
        receipt.cost = result?.usage?.cost ?? result?.cost ?? null;
        if (Number.isFinite(receipt.cost) && receipt.cost > 0) receipt.costStatus = 'reported_balance_charge';
        receipt.usage = receiptUsage(result);
        if (receipt.usage) receipt.usageStatus = 'reported';
        if (terminal?.type !== 'response.completed' || result?.status !== 'completed') {
          throw new GoError('go_incomplete', 'The OpenCode Go response did not complete.');
        }
        if (receivedModels.size !== 1 || !receivedModels.has(MODEL)) {
          throw new GoError('go_model_unverified', 'The OpenCode Go response model differed from the pinned DeepSeek model.');
        }
        if (!SUBSCRIPTION_SOURCES.has(receipt.billingSource) || receipt.cost !== 0) {
          throw new GoError('go_billing_unverified', 'The response did not verify Go subscription billing and zero balance charge.');
        }
        receipt.costStatus = 'verified_subscription';
        const text = answerText(result);
        if (!text) throw new GoError('go_empty', 'OpenCode Go completed without a text answer.');
        receipt.status = 'ok';
        return { text, receipt };
      } catch (error) {
        if (!sent && error?.code === 'decision_unavailable') throw Object.assign(error, { receipt });
        const safe = error instanceof GoError ? error : new GoError(
          sent ? 'go_transport' : 'credential_unavailable',
          sent ? 'OpenCode Go transport interrupted. Call accounting may be unknown.' : 'The Go credential or request was unavailable.'
        );
        receipt.status = sent ? 'failed' : 'unavailable';
        receipt.error = { code: safe.code, message: safe.message };
        throw Object.assign(safe, { receipt });
      } finally {
        receipt.elapsedMs = Date.now() - start;
      }
    }
  };
}

export function createGoModelFromEnv(env = process.env) {
  return createGoModel({
    apiKey: env.ASTRA_OPENCODE_GO_API_KEY,
    apiKeyFile: env.ASTRA_OPENCODE_GO_API_KEY_FILE,
    cli: env.ASTRA_OPENCODE_CLI,
    cliSha256: env.ASTRA_OPENCODE_CLI_SHA256
  });
}
