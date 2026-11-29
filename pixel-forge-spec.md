# Pixel Forge: Especificación de un Modelo de Decisión Distribuida para Tokenización de Pixel Art Generativo

*Tacto, vista y consenso entre pixels: una arquitectura por capas composables*

**Autor:** Carlos C. Montero
**Fecha:** 26 de abril de 2026
**Versión:** 1.0 (especificación pre-implementación)
**Repositorio:** fologan.com

---

## Resumen

Los modelos generativos contemporáneos producen imágenes que aproximan el estilo pixel art pero fallan en su propiedad esencial: la disciplina del grid. Sus outputs contienen anti-aliasing, degradados sutiles, paletas de miles de colores casi idénticos, y bordes que no se alinean con ninguna grilla coherente. El archivo resultante pesa entre cinco y diez veces más que un pixel art equivalente, y queda inutilizable como sprite en motores de juego que asumen paleta indexada y bloques sólidos.

Este documento especifica el modelo algorítmico de **Pixel Forge**, un sistema de normalización, compresión y edición que toma como entrada imágenes generadas por modelos de difusión y produce pixel art canónico: grid disciplinado, paleta finita derivada del contenido, bordes nítidos. El modelo trata cada celda del grid como un agente con percepción dual —el tacto de su propio color de fondo y la vista sobre los tokens públicos de sus vecinos— y combina ambas fuentes mediante un voto ponderado con refuerzos por cadena. Los algoritmos están estructurados en cuatro capas composables que el usuario activa independientemente. El documento cierra con la extensión natural del modelo hacia la vectorización de imágenes.

---

## 1. Planteamiento del problema

Un pixel art tradicional, hecho a mano en Aseprite o Photoshop, satisface tres propiedades:

1. **Dimensiones exactas.** Un sprite de 32×32 contiene exactamente 1024 pixels.
2. **Paleta indexada.** Cada pixel guarda un índice a una tabla pequeña de colores —típicamente entre 8 y 32—, no un valor RGB de 24 bits.
3. **Redundancia espacial.** Bloques contiguos del mismo color permiten que el compresor PNG aplique codificación por longitud de carrera (RLE) de forma eficiente.

Estas tres propiedades hacen que un sprite de 32×32 pese típicamente entre 200 bytes y 1 KB.

Un "pixel art" generado por un modelo de difusión no satisface ninguna. La imagen se genera en alta resolución, típicamente 512×512 o mayor, con ruido continuo. No hay grid implícito. Cada bloque visual de 8×8 o 16×16 pixels reales no tiene un color sólido sino docenas o cientos de pixels con tonos ligeramente distintos, antialiasing en los bordes y degradados sutiles. La paleta contiene miles de colores casi iguales pero no idénticos, y PNG no puede comprimir esto bien porque pierde la redundancia. El resultado puede pesar entre cinco y diez veces más que un pixel art canónico con el mismo aspecto visual.

Pixel Forge resuelve este problema mediante tres operaciones encadenadas:

- **Normalización espacial.** Un canvas de tamaño fijo definido por el usuario al que se ajusta la imagen de entrada independientemente de sus dimensiones originales.
- **Tokenización cromática.** Una paleta derivada del contenido con clasificación HSL en columnas y filas.
- **Decisión distribuida por pixel.** Cada celda decide su token final mediante un voto ponderado que combina su propia percepción del color con la evidencia de sus vecinos.

---

## 2. Modelo conceptual

### 2.1 El pixel como agente

El núcleo conceptual del sistema es tratar cada celda del grid como un agente con dos modalidades de percepción, derivadas de la metáfora corporal: **tacto** y **vista**.

El tacto es la percepción directa del pixel sobre la región de la imagen original que queda detrás de él. Es información cruda, en RGB, derivada del muestreo de N×N puntos dentro de su área. Esta percepción se condensa en un único valor: el `ColorPromedioPixel`, el promedio ponderado de las muestras. Es información privada: solo el pixel mismo conoce su `ColorPromedioPixel`.

La vista es la percepción indirecta sobre los vecinos. Pero los vecinos no exponen su color crudo —ese es su tacto privado—; exponen su clasificación pública, el `SelfToken`. Esto es **encapsulación**: dos pixels con tactos ligeramente distintos pero que clasifican al mismo token son indistinguibles desde la perspectiva de un tercero. Esta propiedad es la fuente de la compresión: la diversidad RGB de la imagen original colapsa a la cardinalidad discreta de la paleta.

### 2.2 Inspiración en Markov Random Fields

El sistema de decisión por consenso entre vecinos es una variante de Markov Random Field, un marco clásico en procesamiento de imágenes para problemas donde la decisión local depende del contexto local. La diferencia con un MRF tradicional es que Pixel Forge **distingue el eje** de la evidencia: no es solo "los vecinos votan", es "los vecinos del eje vertical votan", "los vecinos del eje horizontal votan", etcétera. Esto permite que el algoritmo reconozca estructuras direccionales —líneas, contornos, diagonales— que un MRF isotrópico no captura naturalmente.

### 2.3 Lenguaje ubicuo

El modelo adopta la disciplina del lenguaje ubicuo propuesta por Eric Evans en el marco de Domain-Driven Design. Los nombres de las entidades y operaciones se eligen para ser legibles sin documentación adicional, tanto por humanos como por agentes de IA que lean el código. Un agente que ve `BonusTokenDiagonalDescendente` entiende inmediatamente que se trata de un bonus que opera sobre la diagonal `\` —de noroeste a sureste, como se lee un libro— sin necesidad de un diagrama auxiliar.

---

## 3. Entidades del dominio

### 3.1 Pixel

Cada celda del grid se modela como un objeto con la siguiente estructura:

```
Pixel {
  id: string                          // "Pix024", calculado: row * cols + col + 1
  row: int
  col: int

  colorPromedioPixel: { r, g, b }     // PRIVADO. Promedio del muestreo.
  overrideColorPixel: hex | null      // PRIVADO. Si el usuario pintó manualmente.

  selfToken: tokenId                  // PÚBLICO. Derivado de colorPromedioPixel
                                       //          (o de overrideColorPixel si existe).

  bonusVertical: boolean              // Derivado: ¿vecinoArriba y vecinoAbajo comparten selfToken?
  bonusHorizontal: boolean            // Derivado: ¿vecinoIzq y vecinoDer comparten selfToken?
  bonusDiagonalDescendente: boolean   // Derivado: ¿vecinoNW y vecinoSE comparten selfToken?
  bonusDiagonalAscendente: boolean    // Derivado: ¿vecinoNE y vecinoSW comparten selfToken?

  confidence: int                     // 0–100. Suma de pesos del token ganador.
  finalToken: tokenId                 // Resultado del voto. Lo que se renderiza.
}
```

Tres observaciones críticas sobre esta estructura:

`colorPromedioPixel` y `overrideColorPixel` son privados. Los vecinos nunca los consultan directamente.

`selfToken` es público pero derivado. Nunca es fuente de verdad: siempre se recalcula desde `colorPromedioPixel` —o desde `overrideColorPixel` cuando este existe— contra la paleta vigente. Esto significa que cambiar la paleta no requiere re-muestrear la imagen; solo re-clasificar.

Los cuatro campos `bonus*` son booleanos, no tokens. No guardan a qué color apuntan: ese color es **implícito**, es el que comparten los dos vecinos del eje. Si los vecinos no coinciden, el bonus es `false`. Esta simplicidad es lo que permite que los algoritmos de capas superiores compongan limpiamente.

### 3.2 Token de paleta

```
PaletteToken {
  id: string                          // "PalAzul02"
  hex: string
  hsl: { h, s, l }
  hueColumn: int                      // Columna H según granularidad
  lightnessRow: int                   // Fila L
  visibleToUser: boolean              // false si el usuario lo eliminó
}
```

La paleta es internamente una **lista plana** de tokens. Los campos `hueColumn` y `lightnessRow` son metadatos que permiten organizarla visualmente —una tabla H × L para el panel del usuario— y resolver reasignaciones cuando se elimina un token.

### 3.3 Paleta

```
Palette {
  predefinedTokens: PaletteToken[]    // Generados automáticamente, ocultos al usuario
  recommendedTokens: PaletteToken[]   // Subconjunto sugerido al usuario, visible y editable
  removedByUser: Set<tokenId>         // Tokens que el usuario eliminó explícitamente;
                                       // no se vuelven a recomendar
  hueGranularity: enum                // "Suave" | "Medio" | "Estricto" | "Brutal"
  compressionAggression: int          // 1–100, controla cuántos tokens se sugieren
}
```

La distinción entre `predefinedTokens` —el subsuelo del sistema— y `recommendedTokens` —la superficie editable por el usuario— es importante. El usuario no abruma con cien tonos de azul; recibe un subconjunto curado por el sistema. Los tokens que elimine se memorizan en `removedByUser` y nunca se vuelven a sugerir, ni siquiera tras recargar la paleta automática.

---

## 4. El algoritmo de clasificación: del color al token

El paso fundamental del sistema es la función que toma un color RGB arbitrario y devuelve el token de la paleta más apropiado. Esta función opera enteramente en espacio HSL —matiz, saturación, luminosidad— porque es más cercana a la percepción humana del color que RGB.

### 4.1 Conversión y distancia HSL

El color RGB se convierte a HSL mediante la fórmula estándar. La distancia entre dos colores HSL se define como:

```
d(a, b) = sqrt( (ΔH · wH)² + ΔS² + ΔL² )
```

donde `ΔH` se calcula circularmente como `min(|hA − hB|, 360 − |hA − hB|)`, y `wH` es un peso que modula la importancia del matiz. Cuando ambos colores tienen baja saturación, `wH` se reduce automáticamente porque el matiz pierde relevancia perceptual: un gris desaturado se distingue de otro principalmente por luminosidad, no por matiz. Esta corrección automática es lo que permite que una paleta de solo blancos y negros se clasifique por luminosidad sin lógica especial.

### 4.2 Columnas H y wrap circular

El espacio H se discretiza en columnas según la granularidad seleccionada:

| Preset | Tamaño de columna | Cantidad de columnas |
|---|---|---|
| Suave | 30° | 12 |
| Medio | 20° | 18 |
| Estricto | 10° | 36 |
| Brutal | 5° | 72 |

Las columnas se definen con **wrap explícito sobre el cero**. En granularidad Medio, por ejemplo, la primera columna no es "H = 0 a 20" sino "H = 350 a 10" cruzando el cero. El cálculo de pertenencia es:

```
columnIndex = floor( ((h + columnSize / 2) mod 360) / columnSize )
```

Esto evita que los rojos —centrados naturalmente en H = 0— se fragmenten entre la primera y la última columna del espectro.

### 4.3 Generación automática de paleta

Al cargar una imagen, el sistema:

1. Toma todos los pixels de la imagen normalizada al canvas, o un subconjunto representativo cuando la imagen es grande.
2. Los convierte a HSL.
3. Los asigna a columnas H según la granularidad vigente.
4. Dentro de cada columna, agrupa por similitud de S y L mediante k-means, donde el número de clusters por columna depende del slider de **agresividad de compresión** y de la cantidad de pixels que cayeron en esa columna.
5. Los centroides resultantes constituyen `predefinedTokens`. Un subconjunto se eleva a `recommendedTokens` para exponerse al usuario.

El usuario puede eliminar tokens de `recommendedTokens`, agregar tokens manuales, o regenerar toda la paleta automática. Los eliminados se registran en `removedByUser` y nunca se vuelven a sugerir.

### 4.4 Derivación del SelfToken

Para cada pixel, el `SelfToken` se calcula como:

```
selfToken(pixel) = argmin_{token ∈ recommendedTokens} d(source, token.hsl)
```

donde `source` es `overrideColorPixel` si existe, o `colorPromedioPixel` en caso contrario. El `selfToken` nunca es null: siempre hay un token en la paleta y siempre existe una distancia mínima. Si dos tokens están equidistantes, gana el de menor `id` por estabilidad.

Cuando dos pixels distintos tienen `colorPromedioPixel` ligeramente diferentes —por ejemplo, dos cafés a 4A2C1A y 4D2E1C— pero clasifican al mismo token PalCafe03, son **indistinguibles** para el resto del sistema. Esta es la operación de compresión: reduce la cardinalidad del espacio de colores de miles a unas pocas decenas.

---

## 5. El modelo de voto ponderado

Cada pixel decide su `finalToken` mediante un voto entre las fuentes de evidencia disponibles. Cada fuente vota por un token específico con un peso determinado; los votos se acumulan por token; gana el token con mayor peso total. La suma final se reporta como `confidence`, recortada a 100% si excede.

### 5.1 Fuentes de evidencia y sus pesos

| Fuente | Peso | Vota por |
|---|---|---|
| SelfToken / Override | 60% | El propio selfToken (o el override) |
| BonusVertical directo | 20% | El token que comparten vecinoArriba y vecinoAbajo |
| BonusHorizontal directo | 20% | El token que comparten vecinoIzq y vecinoDer |
| BonusDiagonalDescendente directo | 20% | El token que comparten vecinoNW y vecinoSE |
| BonusDiagonalAscendente directo | 20% | El token que comparten vecinoNE y vecinoSW |
| Refuerzo vertical (vecinoArriba con bonusV=true) | +5% | Mismo token del BonusVertical directo |
| Refuerzo vertical (vecinoAbajo con bonusV=true) | +5% | Mismo token del BonusVertical directo |
| Refuerzo horizontal (vecinoIzq con bonusH=true) | +5% | Mismo token del BonusHorizontal directo |
| Refuerzo horizontal (vecinoDer con bonusH=true) | +5% | Mismo token del BonusHorizontal directo |
| Refuerzo DiagDesc (vecinoNW con bonusDD=true) | +5% | Mismo token del BonusDiagDesc directo |
| Refuerzo DiagDesc (vecinoSE con bonusDD=true) | +5% | Mismo token del BonusDiagDesc directo |
| Refuerzo DiagAsc (vecinoNE con bonusDA=true) | +5% | Mismo token del BonusDiagAsc directo |
| Refuerzo DiagAsc (vecinoSW con bonusDA=true) | +5% | Mismo token del BonusDiagAsc directo |

La suma máxima teórica es `60 + 4·20 + 8·5 = 180%`, que se recorta a 100%. El `confidence` reportado al usuario es por tanto siempre un valor entre 0 y 100, y solo alcanza 100 cuando hay convergencia masiva de evidencia.

Los refuerzos de cada eje se acumulan **independientemente**. Un pixel en la esquina de una L puede tener refuerzo vertical hacia arriba y refuerzo horizontal hacia un lado, sumando ambos, sin que los ejes compitan entre sí. La suma es aditiva por token, no competitiva por eje.

### 5.2 Ejemplos numéricos

**Ejemplo 1: pixel central en una región uniforme café.**

Pix024 tiene `selfToken = PalCafe03` y todos sus ocho vecinos también son PalCafe03. Por tanto:

- SelfToken vota 60% a PalCafe03.
- Los cuatro bonuses directos son `true` y todos votan a PalCafe03: `4 × 20% = 80%`.
- Los ocho refuerzos disparan porque todos los vecinos tienen sus bonuses activos: `8 × 5% = 40%`.

Suma a favor de PalCafe03: `60 + 80 + 40 = 180%` → recortado a **100%**.
`finalToken = PalCafe03`, `confidence = 100`.

**Ejemplo 2: pixel en la esquina de una L.**

Pix024 está en la esquina de una línea café que dibuja una L. Vecino arriba y vecino derecho son café; los demás vecinos son fondo blanco.

- SelfToken (café) vota 60% a PalCafe03.
- BonusVertical: vecinoArriba=café, vecinoAbajo=blanco → `false`. No contribuye.
- BonusHorizontal: vecinoIzq=blanco, vecinoDer=café → `false`. No contribuye.
- BonusDiagDesc: vecinoNW=blanco, vecinoSE=blanco → `true`, vota 20% a blanco.
- BonusDiagAsc: vecinoNE=café, vecinoSW=blanco → `false`.

Para los refuerzos, ningún bonus cardinal directo del Pix024 está activo, así que los refuerzos cardinales no aplican. La diagonal descendente sí está activa, pero los vecinos NW y SE son pixels de fondo que no forman una diagonal continua, por lo que sus propios `bonusDiagDesc` son típicamente `false`.

Suma final: PalCafe03 = 60%, Blanco = 20%.
`finalToken = PalCafe03`, `confidence = 60`.

Este es un pixel del que el sistema dice "estoy razonablemente seguro pero no tengo apoyo vecinal". Una situación honesta.

**Ejemplo 3: pixel en el centro de una línea horizontal de cinco cafés.**

Pix024 es el centro de una línea horizontal de cinco pixels café (Pix022, Pix023, Pix024, Pix025, Pix026). Los vecinos verticales y diagonales son blanco.

- SelfToken vota 60% a PalCafe03.
- BonusHorizontal: vecinoIzq=café, vecinoDer=café → `true`, vota 20% a PalCafe03.
- Refuerzo horizontal: Pix023 tiene `bonusHorizontal = true` porque Pix022 y Pix024 son ambos café. Pix025 tiene `bonusHorizontal = true` porque Pix024 y Pix026 son ambos café. Ambos refuerzos disparan: `+5% + 5% = +10%` a PalCafe03.
- Los otros bonuses directos son `true` también pero apuntan a blanco —porque los pares de vecinos vertical y diagonal son todos blanco—, por lo que blanco acumula 60%.

Suma final: PalCafe03 = `60 + 20 + 10 = 90%`. Blanco = `60%`.
`finalToken = PalCafe03`, `confidence = 90`.

La línea horizontal pintó al pixel central con alta confianza. Si la línea se extendiera a Pix021 y Pix027 también café, los refuerzos seguirían siendo solo dos —porque el pixel central solo observa hasta dos celdas de distancia—, pero los pixels de los extremos sí beneficiarían de su contexto adicional.

---

## 6. Las capas del algoritmo

Las fuentes de evidencia se agrupan en **cuatro capas composables** que el usuario puede activar independientemente:

- **Capa 1: SelfToken.** Siempre activa. Es la línea base; sin ella no hay decisión.
- **Capa 2: Bonus Tokens cardinales.** Toggle. Habilita los bonuses verticales y horizontales directos.
- **Capa 3: Refuerzo por cadena (Algoritmo B).** Toggle. Habilita los refuerzos por bonus de vecinos en ejes cardinales.
- **Capa 4: Refuerzo diagonal (Algoritmo C).** Toggle. Habilita los bonuses diagonales directos *y* sus refuerzos.

Cada capa expone un slider global que escala sus aportes:

| Slider | Default | Rango | Efecto |
|---|---|---|---|
| Self weight | 60 | 0–100 | Peso del SelfToken/Override |
| Bonus base weight | 20 | 0–60 | Peso de cada Bonus cardinal directo |
| Cadena reinforcement | 5 | 0–20 | Peso de cada refuerzo cardinal |
| Diagonal weight | 20 | 0–60 | Peso de cada Bonus diagonal directo |
| Diagonal reinforcement | 5 | 0–20 | Peso de cada refuerzo diagonal |
| Granularidad H | "Medio" | preset | Tamaño de columna H |
| Agresividad de compresión | 50 | 1–100 | Cuántos tokens sugiere la paleta auto |

El "Bonus base weight" se capa a 60 porque si supera al Self, un solo bonus puede vencer al self por sí solo, lo que rompe la lógica del modelo. Si el usuario quiere ese comportamiento debe hacerlo deliberadamente abriendo el rango.

La estructura por capas permite que el usuario explore el espacio de comportamiento del sistema sin saltar entre "modos". Apagar la Capa 4 reduce el sistema al Algoritmo B. Apagar las Capas 3 y 4 lo reduce al Algoritmo A. Apagar todas excepto la 1 produce el clasificador HSL puro, sin contexto vecinal.

---

## 7. El pipeline

El cálculo se realiza en **cuatro pasadas secuenciales** sobre el grid, cada una paralelizable internamente:

**Pasada 1: ColorPromedioPixel y SelfToken.** Para cada celda, se toman N×N muestras de la imagen subyacente, se promedian a `colorPromedioPixel`, y se clasifica contra la paleta para obtener `selfToken`. Lee de la imagen. Escribe a los campos privados y al `selfToken` de cada pixel.

**Pasada 2: BonusTokens directos.** Para cada celda, se consulta el `selfToken` de los ocho vecinos y se calculan los cuatro booleanos: `bonusVertical`, `bonusHorizontal`, `bonusDiagonalDescendente`, `bonusDiagonalAscendente`. Lee de los `selfToken`. Escribe a los campos bonus.

**Pasada 3: Refuerzos.** Para cada celda, se consultan los bonuses de los vecinos pertinentes y se acumulan los refuerzos correspondientes. Esta pasada no escribe nuevos campos persistentes; prepara los pesos para el voto.

**Pasada 4: Voto final.** Para cada celda, se ejecuta el voto ponderado entre todas las fuentes. Se determina `finalToken` y `confidence`. El render usa `finalToken`.

La separación en pasadas es crítica. Si los cuatro pasos se hicieran en uno solo iterando celda por celda, el resultado dependería del orden de iteración —los pixels procesados tarde verían vecinos ya actualizados, los pixels tempranos verían vecinos sin actualizar— y aparecerían artefactos diagonales o de barrido. Las pasadas garantizan **consistencia espacial**: todos los pixels deciden simultáneamente con la misma información del frame anterior.

Si después de la Pasada 4 muchos pixels cambiaron su token respecto a su `selfToken` original, en teoría el pipeline podría reiniciarse desde la Pasada 2 —los `selfTokens` no cambiarían, pero los bonuses sí, y por tanto los votos finales podrían cambiar también—. Esta iteración hasta convergencia es propia de los MRFs clásicos y se considera trabajo futuro (sección 10).

---

## 8. Normalización del canvas

El canvas del sistema tiene **dimensiones fijas** definidas por el usuario al inicio: típicamente 16×16, 32×32, 48×48 o 64×64. Es la grilla de tokens que se va a producir.

La imagen de entrada, cualquiera que sea su tamaño original —100×100, 3000×3000, dimensiones no cuadradas—, se ajusta al canvas mediante un transform de translación y escala. La imagen no se redimensiona destructivamente: el original se preserva como `imageData` interno en su resolución nativa. Lo que se ajusta es el **transform** con el que se proyecta sobre el canvas.

Durante la Pasada 1, cada celda del grid calcula qué región de la imagen original queda detrás de ella —dado el transform vigente— y muestrea ese rectángulo. El usuario puede ajustar el transform en tiempo real, trasladando o escalando, para alinear manualmente el contenido relevante de la imagen con la grilla. El pipeline se re-ejecuta automáticamente en cada cambio del transform, produciendo retroalimentación inmediata.

Esta separación entre **datos** —la imagen original, inmutable— y **transform** —mutable, controlado por el usuario— es lo que permite que el muestreo sea reversible y exploratorio. El usuario puede experimentar con diferentes encuadres sin perder información de la imagen original, y siempre puede volver a un estado anterior cambiando solo los tres números del transform: `x`, `y`, `scale`.

---

## 9. Implicaciones de UX

### 9.1 Sliders y presets

Cada parámetro numérico se expone como slider con un valor default razonable. Los presets de granularidad H se exponen como botones con nombres —"Suave", "Medio", "Estricto", "Brutal"— en lugar de números, porque la traducción mental "20° equivale a Medio" es carga cognitiva innecesaria. El usuario piensa en términos de "qué tan estricto soy con los matices", no en grados.

### 9.2 Override y reasignación

Cuando el usuario pinta manualmente un pixel, se escribe `overrideColorPixel` con el hex elegido. En la siguiente Pasada 1, el pixel deriva su `selfToken` desde `overrideColorPixel` en lugar de `colorPromedioPixel`. El sistema no distingue conceptualmente entre "el pixel sintió este color" y "el usuario asignó este color"; en ambos casos es la fuente de verdad del pixel.

La consecuencia es elegante: el override no vence al algoritmo por decreto sino por matemática. Con peso 60% del self y máximo 20% de cada bonus, un override solitario gana cómodamente; pero un override que coincide con la evidencia de los vecinos suma 100%, exactamente lo deseable. Y un override que contradice claramente el contexto —el usuario pinta de rojo un pixel rodeado de azules— gana de todos modos, pero los bonuses vecinales contribuyen al token vecinal real, no al override. El usuario está editando, no peleando.

Hay una segunda consecuencia, más sutil: cuando el usuario pinta estratégicamente, no está "corrigiendo" al algoritmo sino **inyectando evidencia en la red**. Si pinta un pixel negro en el lugar correcto, los bonuses de los vecinos lo toman en cuenta y la cadena se completa sola. Es co-creación, no override.

### 9.3 Herramientas de inspección

Dos visualizaciones de debug se incluyen en v1:

**Heatmap de confianza.** Overlay opcional que pinta cada celda con un degradado de rojo —baja confianza— a verde —alta confianza—. Permite identificar zonas donde el algoritmo no resolvió bien y donde una edición manual del usuario podría ser útil. Es el feedback honesto del sistema sobre dónde está dudando.

**Vista por capa.** Dropdown que permite renderizar el resultado parcial hasta cada capa: "Solo Self", "+Bonuses", "+Cadenas", "+Diagonales", "Final". Permite entender qué aporta cada algoritmo y depurar problemas localizados. Es especialmente útil cuando se calibran los sliders: el usuario ve directamente qué cambia al activar cada capa.

### 9.4 Edición de paleta

Cuando el usuario elimina un token de `recommendedTokens`, los pixels que lo tenían como `selfToken` simplemente recalculan su clasificación contra la paleta nueva en la siguiente Pasada 1. Cada pixel encuentra su nuevo "más cercano" desde su `colorPromedioPixel` original. No hay agrupación masiva: cada pixel sigue su camino. El comportamiento es **diversidad preservada por defecto**.

Si un grupo de 100 pixels tenía PalAzul02, cada uno se reasigna individualmente al nuevo token más cercano según su matiz exacto. Algunos pueden caer a PalAzul01, otros a PalAzul03, otros a un cyan. Esto preserva la identidad cromática original con la mínima pérdida de información posible dada la paleta reducida.

---

## 10. Trabajo futuro

Las siguientes extensiones quedan fuera del alcance de v1 pero son evoluciones naturales del modelo.

**10.1 Iteración hasta convergencia.** Volver a correr las Pasadas 2 a 4 hasta que el número de pixels que cambian su `finalToken` entre iteraciones caiga por debajo de un umbral. Es la relajación clásica de MRFs y suele mejorar bordes ambiguos a costa de tiempo de cómputo. Particularmente útil para imágenes con muchos contornos complejos.

**10.2 Variantes múltiples.** Generar tres o cuatro versiones del resultado final con parámetros ligeramente distintos y presentarlas al usuario como tarjetas comparables. Especialmente útil cuando la confianza promedio del frame es baja —mucha incertidumbre, muchas zonas en duda—. El usuario elige la variante que mejor captura su intención y el sistema aprende cuál parámetro favorecer.

**10.3 K-clusters por celda más allá de k=2.** El modelo actual asume que cada celda toca a lo sumo dos regiones de color distintas, lo cual se cubre con clasificación HSL directa. Una celda en la esquina de tres colores —un sprite con outline negro, foreground rojo y background blanco confluyendo en un punto— requiere lógica trinaria. La extensión consiste en detectar tales celdas durante el muestreo y aplicar k-means con k mayor.

**10.4 Snap-to-extremes.** Dentro de un cluster de muestras, usar el sample más extremo —el más oscuro, el más claro, el más saturado— como representante en lugar del centroide. Esto produce bordes más puros para sprites con outline marcado, evitando que el promedio del cluster "ensucie" el extremo.

**10.5 Vectorización.** Quizás la extensión más interesante. Una vez que la imagen está tokenizada —es decir, reducida a una cuadrícula discreta de tokens de una paleta finita—, el siguiente paso natural es **derivar un trazado vectorial** de esa cuadrícula. La cuadrícula tokenizada es equivalente a una matriz indexada con regiones contiguas del mismo token; estas regiones son convertibles a polígonos cerrados mediante algoritmos clásicos de tracing como marching squares o Potrace. El pipeline completo sería:

```
imagen RGB de alta resolución
  → posterización por tokenización (Pixel Forge)
  → matriz indexada de tokens
  → marching squares por token
  → polígonos por color
  → SVG
```

Esto convierte a Pixel Forge en algo más que un editor de pixel art: en un **front-end de vectorización**. Las herramientas tradicionales —Image Trace de Illustrator, Potrace— operan directamente sobre la imagen original y luchan con el ruido y los degradados. Pre-procesar la imagen mediante Pixel Forge debería mejorar significativamente la calidad del trazado resultante, porque las regiones a vectorizar ya son discretas y contiguas. Para vectorizar limpiamente cualquier imagen, el método sería entonces: **primero posterizar para reducir su diversidad cromática, después tokenizar para imponer la grilla, y finalmente trazar los polígonos por token**. La granularidad del canvas controla la resolución del vector resultante: un canvas de 64×64 produce un vector con curvas más finas que uno de 16×16.

---

## Referencias

- Evans, E. (2003). *Domain-Driven Design: Tackling Complexity in the Heart of Software*. Addison-Wesley.
- Geman, S., & Geman, D. (1984). Stochastic relaxation, Gibbs distributions, and the Bayesian restoration of images. *IEEE Transactions on Pattern Analysis and Machine Intelligence*, 6(6), 721–741.
- MacQueen, J. (1967). Some methods for classification and analysis of multivariate observations. *Proceedings of the Fifth Berkeley Symposium on Mathematical Statistics and Probability*, 1, 281–297.
- Selinger, P. (2003). *Potrace: a polygon-based tracing algorithm*. http://potrace.sourceforge.net/
- W3C. PNG (Portable Network Graphics) Specification, Second Edition. Indexed-color images and palette compression.

---

*Documento de especificación pre-implementación, abril 2026. Carlos C. Montero · fologan.com*
