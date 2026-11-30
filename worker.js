// Detección del grid y reconstrucción fuera del hilo principal, para que la interfaz no se
// congele. La app hace lo mismo en el hilo principal si el navegador no permite workers.
importScripts('core.js', 'grid.js');

self.onmessage = event => {
  const { id, ...request } = event.data;
  const result = PixelForgeCore.detectAndReconstruct(PixelForgeGrid, request);
  self.postMessage({ id, ...result }, result.recon ? [result.recon.rgba.buffer, result.recon.support.buffer] : []);
};
