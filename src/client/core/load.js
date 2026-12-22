/** Retry transient transport and body-read failures. Invalid data needs user action. */
export async function readAsset(url, type = 'arrayBuffer') {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let retryable = true;
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (response.ok === false) {
        retryable = response.status >= 500 || [408, 429].includes(response.status);
        throw new Error(url + ' HTTP ' + response.status);
      }
      return type === 'response' ? response : await response[type]();
    } catch (error) {
      if (!retryable || attempt >= 2 || error instanceof SyntaxError) throw error;
    } finally {
      clearTimeout(timer);
    }
    await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
  }
}

/** Deduplicate pending requests and expose an explicit retry for a failed layer. */
export function layerLoader(progress, name, load) {
  let pending;
  function start() {
    if (!pending) {
      progress.start(name, name);
      pending = Promise.resolve().then(load).then(() => {
        progress.finish(name);
      }, error => {
        pending = null;
        console.warn(name + ' failed', error);
        progress.error(name, error.message, start);
      });
    }
    return pending;
  }
  return start;
}
