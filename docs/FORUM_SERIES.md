# Temas de Telegram como series en Nuvio

Esta función opcional parte de StreamGram 1.4.1. Cada cuenta decide qué foros publica en su addon. No requiere crear una Custom Series por tema.

## Activación

1. Antes de actualizar, guarda una copia privada del directorio de datos de la instancia. Conserva el mismo volumen y la misma configuración al ejecutar la versión de la rama `feature/telegram-forum-series`. La instalación original 1.4.1 carece de esta opción.
2. En la página personal de la cuenta que pertenece al grupo, abre **Catalogs, Live TV, and Custom Series**. Busca el grupo de Telegram y abre su panel.
3. Pulsa **Previsualizar temas**. Esta primera vista enumera fichas, incluidos los temas cerrados accesibles. General, Clips y Anuncios vienen desmarcados. Marca solo los que quieras publicar.
4. Activa **Convertir temas en series**, escribe **iLuTV — Reacciones** en **Nombre de la fila** y pulsa **Guardar temas**. La selección de canal completo y las series por palabras clave se administran por separado.
5. Puedes cerrar la página. Vuelve a abrir el panel para consultar la fase, los mensajes revisados y los vídeos por tema. La fila puede aparecer parcialmente llena mientras se completa la primera lectura.

## Buscar en Nuvio

Actualiza el complemento para que Nuvio lea el nuevo manifiesto. En **Buscar**, escribe parte del título, por ejemplo **Cyberpunk**, y abre el resultado bajo el nombre de tu fila de reacciones. La búsqueda de esta fila consulta solo los títulos de temas incluidos en tu índice. Ignora mayúsculas, tildes y signos de puntuación. No requiere reescanear.

## Numeración y portadas

El escaneo reconoce temporadas como **2nd Season** y **2ª temporada**. Interpreta el número final cuando coincide con el título del tema o lo corroboran el pie y el archivo. Si dos marcas de la misma temporada encierran una secuencia continua de episodios, completa la temporada de los intermedios que carecen de marca. Si el archivo contradice el pie del vídeo, solo acepta el número propuesto por el pie cuando está entre dos episodios consecutivos de la misma temporada que lo corroboran. Mantiene un solo vídeo para cada rango de capítulos identificado y lo muestra en especiales. Los episodios cero se etiquetan como tales.

Al actualizar desde la primera versión de esta rama, usa **Reescanear** para volver a interpretar los pies de vídeo y los nombres de archivo antiguos. El índice solo guarda los números y las etiquetas calculadas. Las incorporaciones nuevas se procesan automáticamente.

La portada automática admite variantes de puntuación y sufijos de temporada. Si falla en el idioma de la cuenta, comprueba el título en inglés. Si el título es ambiguo o está abreviado, usa **Elegir portada** junto al tema. Introduce el número de la ficha de serie de TMDB que figura en su URL después de /tv/ y pulsa **Guardar temas**. Para recuperar la búsqueda automática, borra ese número y guarda de nuevo. La elección se conserva por cuenta y tema al reescanear y al cambiar el título. Solo modifica la imagen.

## Actualización del addon

En Nuvio actualiza el manifiesto del addon personal después de activar, renombrar o desactivar una fila. Si la lista de catálogos sigue en caché, quita el addon anterior y vuelve a instalarlo con la misma URL de manifiesto que figura en la página personal. La URL da acceso a la cuenta. Nunca la compartas ni la incluyas en capturas o incidencias.

Abre la fila, elige una ficha y comprueba **T2E1** y **T2E2**. Si dos archivos tienen la misma temporada y episodio, abre las fuentes del episodio para elegir uno. Los vídeos ambiguos aparecen como **Sin numerar** en la temporada especial 0, por fecha. El cliente puede mostrar los especiales por separado. El número técnico de esos especiales mantiene estable su enlace.

## Escaneo y privacidad

- El servicio consulta los temas en páginas de 50 y el historial común en páginas de 100 mensajes. Solo procesa los documentos de vídeo pertenecientes a temas incluidos. No descarga el contenido durante el escaneo.
- El trabajo se reparte entre las cuentas, una página por turno. Se conserva el cursor al reiniciar. Telegram puede imponer una espera. La comprobación incremental comienza unos diez minutos después de terminar la pasada anterior.
- **Reescanear** reconstruye el índice del grupo desde cero. Úsalo para recoger ediciones, numeraciones corregidas o vídeos eliminados. Durante la reconstrucción las fichas se rellenan de nuevo. Incluir un tema antes excluido también requiere releer el historial.
- Si TMDB está configurado, se consulta el título de cada tema incluido para solicitar su portada. La búsqueda automática exige una coincidencia única con el título normalizado. En otro caso se usa la imagen de StreamGram. Los números proceden siempre de Telegram.
- Protege el directorio privado `data/forums/` igual que `data/config.json`. Contiene ajustes, títulos, referencias de Telegram y números de episodios. El índice no conserva mensajes ni pies de vídeo. Las copias de preferencias antiguas no contienen este directorio. Conserva el volumen completo. Al importar una configuración completa se reinician los índices de foros.
- La visibilidad se revisa durante la sincronización. La reproducción usa el cliente de la cuenta y los permisos de Telegram. Una ficha en caché puede tardar en desaparecer tras perder el acceso.

## Reversión

Desmarca **Convertir temas en series**, pulsa **Guardar temas** y actualiza el addon. Esto retira la fila y limpia sus vídeos indexados. Para volver al programa previo, detén la versión de la rama y arranca la versión 1.4.1 con el mismo volumen. Esa versión ignora `data/forums/`. Las selecciones de Series Channels, Custom Series y los demás catálogos permanecen independientes.
