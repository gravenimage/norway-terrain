/** Run one CPU-heavy preparation job off the UI thread. Keep the original
 * buffer available for browsers unable to start module workers. */
async function runJob(kind, buffer, options, fallback) {
  let worker, timer;
  try {
    worker = new Worker(new URL('../workers/layer-worker.js', import.meta.url), { type: 'module' });
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Worker timeout')), 15000);
      worker.onmessage = ({ data }) => {
        if (data.error) reject(new Error(data.error));
        else resolve(data);
      };
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error(event.message));
      };
      worker.postMessage({ kind, buffer, options });
    });
  } catch (error) {
    worker?.terminate();
    worker = null;
    console.warn('Preparing ' + kind + ' locally', error);
    return fallback(buffer, options);
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}

// Fetch both files immediately but serialize the two large index builds.
let idle = Promise.resolve();
export function prepareLayer(kind, buffer, options, fallback) {
  const result = idle.then(() => runJob(kind, buffer, options, fallback));
  idle = result.then(() => {}, () => {});
  return result;
}
