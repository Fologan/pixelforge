# Pixel Forge (beta)

Pixel Forge convierte imágenes que imitan pixel art, como las que generan los modelos de
difusión o los reescalados, en pixel art de verdad: un pixel por celda, una paleta finita
y bordes nítidos.

Todo corre en el navegador: la imagen nunca sale del dispositivo. El modelo está descrito en
[`pixel-forge-spec.md`](pixel-forge-spec.md).

## Cómo funciona

1. **Detección del grid** (`grid.js`). Mide la periodicidad de los bordes en los dos ejes,
   elige el paso con un ranking de candidatos y cuenta las celdas. También sigue rejillas
   deformadas o con deriva.
2. **Reconstrucción** (`grid.js`). Cada celda vota entre los colores de una cuantización
   global, con más peso en su centro. Si una zona tiene la rejilla desplazada (bloques con
   otra fase), sus ventanas de muestreo se mueven con ella. Después, los colores que aparecen en una o dos celdas y
   son mezclas de borde vuelven al color de la paleta del que salen.
3. **Paleta y voto** (`core.js`). Los colores se agrupan en tokens. Cada celda decide su token
   combinando su propio color con lo que ven sus vecinos, en capas que se activan por separado.

`core.js` y `grid.js` no dependen del DOM: los usan igual la app (`index.html`), los tests y la
línea de comandos. `native/` es un port a Rust de la detección y la reconstrucción que da exactamente
los mismos pixeles.

## Usarlo

Abre `index.html` en un navegador, o sírvelo con cualquier servidor estático:

```sh
python -m http.server 8000
```

Abre, arrastra o pega una imagen, o prueba uno de los dos demos (`demo/`, imágenes generadas
con IA). La app detecta el grid sola, muestra el tamaño y la confianza, y avisa si la
confianza es baja. En «Grid» se ajustan columnas y filas a mano, un joystick mueve la
rejilla media celda hacia cada lado cuando las celdas caen en los bordes, y «Subdividir»
parte cada celda en 2 × 2 (×2) para detalles que no caben en una celda, como la curva de un ojo; ×4
(4 × 4, experimental) se enciende manteniéndolo 3 s. El comparador muestra cuánto
pesa el archivo abierto y el PNG del resultado, y «Exportar», cuánto baja. Las
imágenes de más de 4 MP se reducen por un factor entero antes de procesarlas. La detección y
la reconstrucción corren en un Web Worker (`worker.js`). Servida por http(s), la app se guarda
para usarse sin conexión (`sw.js`). El botón «Beta» muestra la versión y el historial de
commits, que se lee de la API de GitHub solo al abrirlo.

La interfaz está en inglés por defecto y también en español, portugués, japonés y chino
(se elige en la ventana de Chispa, la mascota). Los textos están en `i18n.js`.

Sobre el resultado: inspeccionar una celda (su color, su token y el voto por capas), pintar,
proteger (la celda conserva su color y sale del voto), borrar retoques y encuadrar (mover,
escalar y rotar la imagen antes de procesarla). La vista de confianza y el comparador con el
original ayudan a revisar.

Colores: la paleta sale sola y se muestra en tiras por familia (negros, blancos, grises y cada
tono). Además de los colores más frecuentes, incluye todo color con presencia que quedaría
lejos de la paleta, para que un tono minoritario (los magentas de una galaxia sobre un fondo
azul) no desaparezca. El botón «Familias» agrupa la paleta en tiras y agrega los niveles (punto negro y punto blanco, que
igualan los casi negros y los casi blancos y suben el contraste, sobre la imagen o sobre la
paleta) y un slider por tira que reduce sus colores fundiendo los más parecidos. Imagen y
paleta guardan cada una sus ajustes mientras la pestaña está abierta; al abrir otra imagen
vuelven a los de fábrica. Con clic derecho un
color se apaga y queda tachado junto con los casi iguales; otro clic derecho lo enciende.

Antes del voto, el color propio de cada celda se corrige mirando los pixeles de la imagen:
una línea de una celda de grueso que cae a media celda se lleva entera a una de las dos
celdas (reacomodo 0.5×; con celdas de menos de 10 pixeles no se aplica), y un color no se
le da a una celda cuyos pixeles tienen otro tono (respaldo de tono).

En «Avanzado» están las capas, las guardas, las correcciones de antes del voto, los pesos y la
repetición del proceso paso a paso. Se exporta en PNG (tamaño nativo o ampliado), SVG, JSON
del modelo y paleta `.hex`; la paleta se importa desde `.hex`, `.gpl`, `.txt` o `.json`.

Desde la línea de comandos (Node 20 o superior, sin dependencias):

```sh
node cli.js entrada.png -o salida.png          # un pixel por celda
node cli.js entrada.png --scale 8 --json       # ampliado ×8; la detección en JSON
```

`package.json` declara el comando `pixelforge` y exporta `grid.js` (y `core.js` como
`pixel-forge/core`). Está marcado como privado: no se ha publicado en npm.

Tests:

```sh
node --test test/*.test.js
```

## Estado

Pixel Forge está en beta. Funciona de principio a fin (cargar, detectar, reconstruir,
retocar y exportar), pero hay dos frentes abiertos:

- **Celdas grandes.** Con pixeles de unos 16 px o más (por ejemplo, un sprite de 32 × 32 en
  una imagen de 1024 px) la detección a menudo devuelve un múltiplo del tamaño real, incluso
  con imágenes limpias. Mientras tanto, la app avisa de la confianza baja y el tamaño se puede
  ajustar a mano.
- **Colores.** La forma en que se agrupan los colores en la paleta se está revisando.

## Licencia

MIT. Ver [`LICENSE`](LICENSE).
