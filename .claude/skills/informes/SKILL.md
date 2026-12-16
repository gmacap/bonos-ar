---
name: informes
description: "La biblioteca privada de informes del usuario —reportes de bancos y brokers, papers, informes oficiales, notas de prensa, textos modelo de estilo—: carga lo nuevo (lo lee una sola vez, escribe una nota por fuente con sus datos clave y actualiza el índice) y responde preguntas citando qué informe dice qué, de qué fecha y en qué página. Usar cuando el usuario diga que dejó informes o material nuevo, pida procesar informes o referencias, pregunte qué dicen los informes, los reportes, el research o un emisor puntual (PPI, Balanz, StoneX…) sobre un tema, pida un consenso o un resumen de lo leído, o escriba /informes o /referencias."
---

# Biblioteca de informes

La carpeta donde el usuario deja reportes, papers y textos para que los uses como
fuente: para contestarle preguntas, para el comentario de mercado y para
cualquier análisis donde sirvan. Es **privada**: vive en su OneDrive, fuera del
repo, porque bonos-ar es público y buena parte del material es pago o interno.
Esta skill es sólo el procedimiento; el contenido nunca entra al repo.

La idea central: **cada documento se lee una sola vez**. Después se trabaja con
el índice y las notas, y el original se abre sólo para un dato puntual. Por eso
la calidad de las notas es todo: si una nota es mala, el documento no existe.

## Dónde está

`../../Referencias comentario`, relativo a la raíz del repo (queda en
`Documentos\Santos\Referencias comentario`). Si no existe, decíselo al usuario y
no la crees en otro lado.

```
fuentes\            lo que deja el usuario, tal cual (puede usar subcarpetas)
  estilo\           textos que él marcó como modelo de estilo
    evitar\         textos que marcó como ejemplo de lo que no hay que hacer
  links.md          links, uno por línea, con una nota opcional
notas\              una por fuente, la escribís vos
INDICE.md           el registro: una fila por fuente procesada
marcos.md           formas de leer el mercado que aportan las fuentes
estilo.md           la guía de estilo del comentario
LEEME.md            instrucciones para el usuario
```

## A. Cargar lo nuevo

### 1. Ver qué hay de nuevo

Es nuevo todo archivo de `fuentes\` (con sus subcarpetas) y toda línea de
`fuentes\links.md` que empiece con http y no figure en `INDICE.md`. El índice es
el único registro: no hay otro.

Si no hay nada nuevo, decilo y terminá.

### 2. Leer cada fuente entera, una sola vez

- **PDF**: con Read, de a 20 páginas (`pages`). Los escaneados se leen como imagen.
- **Word y Excel**: con las skills `docx` y `xlsx`.
- **Link**: con WebFetch. Si está detrás de un paywall, pedile al usuario el PDF.
- **Imagen o captura**: con Read.

Si una fuente no se puede leer, va igual al índice, con `pendiente — <motivo>` en
la columna de la nota, y se lo decís al usuario. No la saltees en silencio: la
próxima corrida la volvería a intentar sin que nadie sepa por qué falla.

Si son muchas, procesalas de a tandas y contale al usuario cuántas faltan.

### 3. Escribir la nota

`notas\AAAA-MM-DD-<emisor>-<tema-corto>.md`, con la fecha del documento, no la de hoy:

```markdown
---
titulo:
emisor:
fecha: AAAA-MM-DD
archivo: fuentes/...        (o url: ..., si es un link)
tipo: reporte | paper | informe-oficial | prensa | hilo | otro
citable: sí | no
temas: [...]
vigencia: estructural | hasta AAAA-MM-DD
estilo: no | candidato | modelo | evitar
---

## Qué dice
## Datos clave
## Para qué sirve
## Estilo        (sólo si estilo no es "no")
```

- **Qué dice**: la tesis y los argumentos, con tus palabras. No copia párrafos, y
  es corto: lo que no entra en quince líneas no es un resumen.
- **Datos clave**: los números, proyecciones y recomendaciones de la fuente, uno
  por línea, tal como los dice ella, con la página: `- Inflación de noviembre
  esperada: 2,1% m/m (p. 4)`. Es lo que permite contestar una pregunta sin
  volver a abrir el PDF, así que no ahorres acá: todo número que alguien podría
  preguntar va, con su unidad y su fecha si no es la del informe.
- **Para qué sirve**: qué lectura, qué pregunta o qué contexto aporta, y en qué
  situación se usaría. Si sirve para el comentario, decilo en una línea propia
  ("Comentario: …"); lo mismo para cartera o mesa si aplica.
- **Temas**, de esta lista, para encontrarla después: `tasa-fija`, `cer`,
  `tamar`, `dlk`, `duales`, `bonares`, `globales`, `bopreales`, `provincias`,
  `ons`, `curva`, `breakeven`, `fx`, `bcra`, `liquidez`, `licitaciones`,
  `inflacion`, `actividad`, `fiscal`, `deuda`, `fed`, `treasuries`,
  `emergentes`, `politica`, `estrategia`, `estructura`.
- **Citable: sí**, sólo si es público y se puede linkear: BCRA, INDEC, el Tesoro,
  el FMI, un paper publicado, una nota de prensa. Reportes de bancos o de brokers,
  material pago o interno: **no**. Ante la duda, no.
- **Vigencia.** Un reporte sobre la licitación de la semana vence con la
  licitación; un paper sobre cómo se forma la prima por plazo es estructural. Lo
  que venció no se borra: sirve para preguntas sobre el pasado y para ver cómo
  cambió la opinión de un emisor.
- **Los números de la fuente** son la opinión o la proyección de quien los
  escribió, no datos de mercado: nunca van a la ficha del comentario ni a pesos,
  dólares o Twitter.

### 4. Evaluar el estilo

- Lo que está en `fuentes\estilo\` ya viene marcado por el usuario como modelo, y
  lo que está en `fuentes\estilo\evitar\`, como ejemplo de lo que no hay que hacer.
- Lo demás lo evaluás vos, con los criterios que ya pidió para el comentario:
  ¿cada dato va con su lectura? ¿arranca por lo que más importa? ¿frases cortas,
  sin relleno y sin explicar lo obvio? ¿separa lo medido de lo interpretado? ¿los
  titulares informan sin números? Si un texto se destaca, lo proponés como
  candidato, con el recurso puntual que tomarías de él. En la nota queda
  `estilo: candidato` hasta que el usuario decida: con su OK pasa a `modelo`;
  si lo descarta, a `no`.
- Si un texto suena bien pero rompe una regla del comentario —explica el
  movimiento con una noticia, afirma en vez de sugerir—, se anota como `evitar`.

### 5. Actualizar el índice

Una fila por fuente, la más nueva arriba:

| fecha | título | emisor | citable | temas | vigencia | estilo | nota |

### 6. Proponer marcos y estilo, nunca aplicarlos solo

`marcos.md` y `estilo.md` cambian qué se les dice a los clientes y cómo, así que
**nada entra sin el OK del usuario**. Juntá las propuestas de toda la corrida y
mostralas juntas:

- **Marco**: una forma de leer que el preámbulo de la ficha no tenga ya. Una o dos
  líneas: qué mirar, qué puede significar, cuándo aplica y de qué nota sale.
- **Estilo**: un recurso concreto, con un fragmento corto de ejemplo, el formato
  (comentario o hilo) y de dónde sale. Nunca "escribí como X": un recurso se
  puede aplicar y controlar; una imitación, no.

Con el OK, los agregás. Si `estilo.md` pasa de una página o `marcos.md` de dos,
proponé qué sacar: una guía que no se puede aplicar entera no sirve.

### 7. Contarle al usuario

Qué se leyó; qué nota salió de cada fuente, en una línea; qué quedó pendiente y
por qué; lo más relevante que traen, si algo se destaca (un cambio de visión de
un emisor, un consenso que se rompe); y las propuestas de marcos y estilo que
esperan su OK.

## B. Responder preguntas

Cualquier pregunta sobre lo que dicen los informes: "¿qué esperan para la
licitación?", "¿qué dice PPI de los duales?", "¿hay consenso sobre la inflación
de diciembre?", "¿cómo cambió la visión de StoneX sobre la duration?",
"resumime lo que entró esta semana".

1. **Primero cargá lo nuevo.** Si en `fuentes\` hay algo que no está en el
   índice, procesalo antes (parte A): una pregunta contestada sin el último
   informe que dejó el usuario es peor que una demora. Si es mucho, decile cuánto
   hay y preguntale si espera o si contestás con lo ya cargado.
2. **Buscá en el índice** las fuentes que tocan el tema: por temas, emisor y
   fecha. Para una pregunta sobre el presente, las vigentes y más nuevas; para
   una sobre el pasado o sobre cómo cambió una opinión, todas las que apliquen.
3. **Leé esas notas.** Si la respuesta necesita un número o una afirmación que la
   nota no tiene, abrí el original en la página que corresponde. Si de paso
   encontrás algo que la nota debió tener, sumalo a sus datos clave.
4. **Contestá:**
   - Lo primero, la respuesta. Después el detalle por fuente.
   - **Cada afirmación con su fuente**: emisor, fecha y página ("StoneX, 28/09,
     p. 2"). Sin fuente no se afirma.
   - **Si las fuentes no coinciden, decilo** y mostrá quién dice qué. Un consenso
     sólo se llama consenso si la mayoría de las fuentes vigentes dice lo mismo.
   - **Avisá la antigüedad**: si lo más nuevo sobre el tema está vencido o tiene
     semanas, decilo antes de la respuesta, no al final.
   - **Lo que no está en los informes, no lo rellenes.** Si no hay nada, decilo.
     Si sumás algo de afuera —conocimiento general, datos de la app como la
     curva, el REM o el archivo de Curvas—, que se note que es otra cosa y de
     dónde sale. Lo que dice un informe es una opinión; lo que sale de la app es
     un dato de mercado: no los mezcles en la misma frase.
   - Es una conversación entre vos y el usuario: podés citar frases cortas de un
     informe pago, pero nunca transcribir párrafos.
   - **Nada de recomendaciones propias.** Si un informe recomienda algo, se
     cuenta como lo que dice ese informe.
5. Si la pregunta deja algo para revisar después —un dato que el usuario quiere
   seguir, una contradicción a resolver—, ofrecé anotarlo en `marcos.md` (con su
   OK, como siempre) en vez de guardarlo en la memoria.

## Qué NO hacer

- **Nada de esta carpeta entra al repo**: ni fuentes, ni notas, ni resúmenes, ni
  respuestas. bonos-ar es público.
- **No copies párrafos** de las fuentes en las notas, en los marcos, en la guía
  ni en las respuestas.
- **No marques como citable** algo que no se pueda linkear públicamente.
- **No cambies `marcos.md` ni `estilo.md` sin el OK del usuario.**
- **No contestes desde la memoria** de una lectura anterior: abrí la nota. Las
  notas pueden haber cambiado y la memoria se equivoca de fecha y de emisor.
