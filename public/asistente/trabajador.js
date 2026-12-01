// Se ejecuta en segundo plano (Web Worker) para que la cámara y el dibujo no se queden parados mientras se analiza un
// fotograma grande: recibe el fotograma de unos 1280 px, busca la hoja con precisión y comprueba la rejilla, la
// nitidez y los reflejos. Devuelve el resultado con las esquinas en píxeles de ese fotograma.
import { reducir, evaluar } from "./detector.js";
self.onmessage = e => {
  const { id, img } = e.data;
  const peq = reducir(img, 360), r = evaluar(peq, img), k = img.width / peq.width;
  if (r.hoja && r.hoja.esquinas) r.hoja = { ...r.hoja, esquinas: r.hoja.esquinas.map(([x, y]) => [x * k, y * k]) };
  if (r.est) r.est = { giro: r.est.giro, puntos: r.est.puntos, lineas: r.est.lineas };
  self.postMessage({ id, r });
};
