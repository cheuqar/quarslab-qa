import { randomUUID } from 'node:crypto';
import { createGoModel, createGoModelFromEnv, goDetails } from '../../adapters/opencode-go.mjs';
import { createHttpModel, credential } from '../../adapters/http-responses.mjs';
import { RequestError } from './workflow.mjs';

export function createModelSettings({ personal, env = process.env } = {}) {
  const go = createGoModelFromEnv(env);
  const http = env.ASTRA_MODEL_HTTP_ENDPOINT || env.ASTRA_MODEL_HTTP_MODEL || env.ASTRA_MODEL_HTTP_API_KEY_FILE;
  if (go && http) throw new Error('Configure a single model connection.');
  const configured = http ? createHttpModel({
    endpoint: env.ASTRA_MODEL_HTTP_ENDPOINT,
    model: env.ASTRA_MODEL_HTTP_MODEL,
    apiKeyFile: env.ASTRA_MODEL_HTTP_API_KEY_FILE,
  }) : go;
  let connection = null;

  function connect(adapter, mode) {
    connection = { adapter, mode, id: randomUUID(), verification: 'configured' };
  }
  if (configured) connect(configured, env.ASTRA_OPENCODE_CLI ? 'pinned-cli' : 'host');

  function view() {
    const settings = { editable: Boolean(personal), go: goDetails, current: null };
    if (connection) {
      const { adapter, mode, id, verification, lastFailure } = connection;
      settings.current = { ...adapter.details, mode, id, verification, lastFailure };
    }
    return settings;
  }

  return {
    view,
    adapter: {
      async complete(request) {
        const selected = connection;
        if (!selected) throw new Error('Model connection is unavailable.');
        try {
          const { receipt, text } = await selected.adapter.complete(request);
          selected.verification = receipt.provider === 'opencode-go' ? 'go-subscription' : 'http-response';
          delete selected.lastFailure;
          return { receipt, text };
        } catch (error) {
          if (error.modelError && !request.signal?.aborted) {
            selected.lastFailure = { code: error.code, httpStatus: error.receipt?.httpStatus };
          }
          throw error;
        }
      },
    },
    authorize(body) {
      if (!connection) throw new RequestError(409, 'Set up a model first. You can still open saved results.');
      if (body.allowModel !== true || body.modelConsent !== connection.id) {
        throw new RequestError(409, 'Check the model and its destination on screen again, then confirm that you may send this data.');
      }
      return { ...connection.adapter.details, confirmedAt: new Date().toISOString() };
    },
    change(body) {
      if (!personal) throw new RequestError(403, 'An administrator manages the model connection for this installation.');
      if (body.provider === 'disabled') {
        connection = null;
        return view();
      }
      if (body.approve !== true) throw new RequestError(400, 'Confirm where data will be sent for this model.');
      try {
        if (body.provider === 'opencode-go') {
          connect(createGoModel({ apiKey: credential(body.apiKey) }), 'memory');
        } else if (body.provider === 'http-responses') {
          connect(createHttpModel({
            endpoint: body.endpoint,
            model: body.model,
            apiKey: body.apiKey === '' ? undefined : body.apiKey,
          }), 'memory');
        } else {
          throw new RequestError(400, 'Choose a supported model connection.');
        }
      } catch (error) {
        if (error.modelError) throw new RequestError(400, error.message);
        throw error;
      }
      return view();
    },
  };
}
