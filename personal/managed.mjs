export function managedShutdown(shutdown) {
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    try {
      await shutdown();
    } catch (error) {
      process.exitCode = 1;
      console.error('Shutdown failed:', error.code ?? error.name);
    } finally {
      if (process.connected) process.disconnect();
    }
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (process.send) {
    process.on('message', message => {
      if (message === 'quarslab:stop') void stop();
    });
    process.once('disconnect', stop);
  }
}
