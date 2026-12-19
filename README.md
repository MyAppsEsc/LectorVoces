# LectorVoces

Lector de libros en voz alta para el móvil (app web instalable). Uso personal.

- **Biblioteca**: añade PDF o TXT, o pega un texto (un discurso, un artículo). Los PDF escaneados se pueden pasar por OCR en español.
- **Limpieza para escuchar**: quita índices, números de página, cabeceras, notas al pie, fotos y pies de foto, y pone punto a los títulos.
- **Texto preparado para leer** (`static/normaliza.js`): 1.º → primero, Alfonso XIII → Alfonso trece, siglo XX → siglo veinte, 1936 → mil novecientos treinta y seis, Sr. → señor, 25 % → veinticinco por ciento, fechas, unidades…
- **Palabras extranjeras en fonético**: con `GEMINI_API_KEY` la app detecta nombres y expresiones en otros idiomas y los lee en fonética española (Shakespeare → Chéikspir). La lista se puede editar en cada libro.
- **Lectura**: resalta la frase que se lee, guarda por dónde vas, velocidad 0,8×–2×, controles en la pantalla de bloqueo.
- **Voces naturales gratis**: voces neuronales de Microsoft (edge-tts), con velocidad, tono y un efecto opcional de "radio antigua" o "gramófono".
- **Voces clonadas**: sube 10–30 s de audio o vídeo de una persona; el servidor lo recorta y limpia (pensado para grabaciones de hace un siglo) y genera la voz con Chatterbox multilingüe en Replicate (unos 0,006 $ por fragmento de 300 caracteres).
- **Exportar a MP3** un rango de páginas, o **descargar el texto limpio** para leerlo con tu voz propia en Kaggle (carpeta `kaggle/`).

Todo (libros, voces, audio ya generado) se guarda en el propio móvil. El servidor no guarda nada.

## Variables de entorno (Render → Environment)

| Variable | Para qué |
|---|---|
| `APP_PASSWORD` | Contraseña para entrar en la app (recomendado: la URL es pública). |
| `REPLICATE_API_TOKEN` | Clave de https://replicate.com/account/api-tokens para las voces clonadas. |
| `REPLICATE_MODEL` | Opcional. Por defecto `resemble-ai/chatterbox-multilingual`. |
| `GEMINI_API_KEY` | Clave gratuita de https://aistudio.google.com/apikey para pasar palabras extranjeras a fonético. |
| `GEMINI_MODEL` | Opcional. Vacío = elige solo un modelo Flash disponible. |

## Instalar en el móvil

Abre la URL de Render en Chrome (Android) o Safari (iPhone) → menú → *Añadir a pantalla de inicio*.

## Desarrollo local

```bash
docker build -t lectorvoces . && docker run -p 10000:10000 -e APP_PASSWORD=1234 lectorvoces
```
