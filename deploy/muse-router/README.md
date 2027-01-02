# Piloto de reparto de Muse

Ejecutar con Python 3.12 y aiohttp desde una carpeta privada con permisos 0700.
El proceso escucha en un socket Unix local. Requiere una clave de operador aleatoria
de al menos 40 caracteres en `operator.key` con modo 0600. No exponerlo a clientes.
El servidor necesita la ruta de un cliente de pruebas de la pasarela privada en
`ENGINE_CLIENT`, el ejecutable autorizado de 1Password en `OP_BIN`, las muestras
locales del grupo en `SALAD_SAMPLES` y el fin de la prueba como marca Unix en
`SALAD_DEADLINE`. No pasar credenciales en esas variables.

- GET /status devuelve la capacidad admitida, peticiones propias en curso, errores
  y coste aproximado de las réplicas Salad en ejecución según las muestras a
  0,09 USD/h. Los intervalos sin datos superiores a 90 s quedan truncados.
- POST /probe acepta únicamente un objeto JSON con un entero `number` de 1 a 999.
  Genera una suma de prueba sin transferir conversaciones. Ambos métodos requieren
  la clave del operador en Authorization como Bearer.

El piloto reserva como máximo una consulta en la pasarela de Engine para evitar
competir con producción. La disponibilidad del catálogo no garantiza inferencia.
Salad distribuye entre sus propias réplicas, cuatro plazas por réplica lista.
El piloto no administra la facturación, no compra GPU y no sustituye al apagado
del monitor. No habilitar tráfico de cuentas sin consentimiento específico,
admisión de contexto y liquidación de créditos en el coordinador.

El servicio de usuario muse-router se ejecuta junto a Engine. En su carpeta
privada, current apunta a la revisión instalada y paths.conf contiene solo
rutas y el límite temporal. Al terminar la prueba se excluye Salad y siguen
disponibles el estado y las sondas de Vast. El servicio no reinicia las GPU.

## Descargas de Salad durante la prueba

El temporizador muse-downloads consulta los eventos de descarga y verificación
de cada réplica de la versión 3 del ensayo hasta el 27 de diciembre de 2026
a las 16:15 UTC. Registra en download-events.jsonl el tiempo y los MB/s efectivos
(incluida la comprobación de integridad). Hasta entonces, estima el tiempo total
suponiendo que los cuatro flujos de los dos archivos auxiliares y los cinco del
modelo reciben el mismo ancho de banda. Esta aproximación puede fallar.

Solo pide reasignar una réplica sin servicio con estimación superior a 15 minutos
o que ya lleve 15 minutos sin verificar los pesos. Exige dos observaciones, otra
réplica lista y una segunda lectura del estado. Nunca repite una orden incierta
para la misma instancia. Limita las solicitudes a dos por hora, separadas por
15 minutos, y evita cambios durante los últimos 15 minutos. Si faltan permisos
o Salad limita las consultas de registros, la ejecución falla sin reasignar.
Sin --live solo muestra la decisión. No interviene en el apagado ni en Vast.

Los dos servicios leen también pilot.conf desde la carpeta privada del gestor.
PILOT_SALAD es la URL HTTPS del gateway terminada en /v1, PILOT_ROOT es la URL
de la API de la organización, PILOT_GROUP es la ruta relativa del grupo desde
/projects y PILOT_GROUP_ID su UUID. PILOT_KEY_REF es la referencia de 1Password.
Mantener ambos archivos de configuración con permisos 0600, fuera del repositorio.
No incluir valores de claves. Las fechas, la versión y la huella de la imagen
del piloto están fijadas para evitar actuaciones sobre otros despliegues.

## GPU compartidas de Mycellios

El piloto anterior sigue limitado a sondas. En producción, el coordinador admite
MYCELLIOS_SHARED_GPU_CONFIG como ruta a un archivo privado con key y los orígenes
HTTPS de SaladCloud muse y media. No incluir rutas ni credenciales en las URL.
Activar únicamente con autenticación de red del grupo y el aviso nuevo publicado
en Agent. Omitir el archivo desactiva los destinos nuevos. Drenar trabajos antes
de retirar media para conservar el acceso a resultados ya pagados.

Con ambos destinos activos, las solicitudes de texto de pago de hasta 32 768 tokens estimados se reparten
entre Salad y el nodo anterior. Las imágenes de entrada y el contexto largo
siguen en el nodo anterior. Un fallo de Salad desvía las siguientes solicitudes
durante 30 segundos. Nunca se reenvía una generación de resultado incierto.

Para usar solo Salad en texto de pago, incluir `museOnly: true` junto a
`muse` en el archivo privado. Conservar la configuración de Vast si proporciona
cobertura de cuenta. Sin configuración de Vast, el origen `muse` también
funciona por separado. El catálogo exige que /v1/models anuncie muse-3090
con 32 768 tokens o, solo en modo dedicado, 131 072. Para el perfil largo, configura una sesión por GPU.
En el perfil largo, si la estimación en bytes supera la ventana, el coordinador
reserva el máximo y verifica la plantilla y los tokens en Salad tras autorizar
la petición y antes de generar. La liquidación usa el consumo real. Solo se acepta texto con hasta 4096 tokens de salida y
se comprueba la disponibilidad antes de reservar saldo. Si Salad falla, se retira
la oferta hasta recuperar el servicio. Para volver al reparto original,
retirar museOnly con la pasarela anterior disponible. Las compras nuevas con museOnly explícito usan el límite diario y el
límite por petición. El alquiler se paga por tiempo, por lo que no consume
el saldo acumulado de proveedores. Se conservan los cobros al usuario y
las reservas pendientes. No se acreditan aportaciones de nodos personales.

Para servir Qwen4 en lugar de Muse, indicar el origen `qwen` y omitir `muse` y
`museOnly`. Es siempre un grupo dedicado: /v1/models debe anunciar qwen4-3090 con
131 072 tokens. Admite texto e imágenes incrustadas con hasta 4096 tokens de salida. El catálogo
publica mycellios/managed/vast/qwen4-35b-a3b y deja de publicar el de Muse, sin
redirigir un nombre al otro. El proveedor contable conserva el nombre histórico
salad-muse. Para volver atrás, restaurar el archivo privado anterior.

En la versión 16 del grupo multimedia se inserta media-worker.py antes de la última
llamada a start() y se llama a prepare_shared() justo antes del arranque. Mantener
el grafo, el manifiesto, los controladores anteriores y el bloqueo exclusivo de GPU.
Comprobar /status antes de anunciar los modelos. El trabajador admite una tarea
por vez y conserva las salidas 30 minutos para su recogida. El coordinador
identifica la compra por cuenta y clave de idempotencia, guarda el vídeo antes
de liquidar y solo lo descarga la cuenta que pagó. Si se pierde la réplica
antes de recoger el resultado, revisar la reserva sin reenviar el encargo.
Si la GPU rechaza la solicitud antes de aceptarla, se libera la reserva al
momento. Si se pierde el resultado sin recibo, el coordinador libera la reserva
a los 90 minutos sin reenvío. No se tocan las compras con recibo o en sondeo.

### Preparación de memoria por fase

En el trabajador multimedia v16, el vídeo necesita primero una imagen de
referencia. Conserva ambos juegos de pesos verificados en disco. Configura
`MYCELLIOS_MEDIA_READAHEAD_MIB` de 1 a 4096 para pedir a Linux que adelante
lecturas de los archivos de la fase actual en la caché recuperable. El valor
predeterminado es 0. Al pasar a vídeo se cancelan las siguientes lecturas de
imagen. El límite es por fase y se reparte entre sus archivos. El núcleo
puede descartar las páginas. Este ajuste deja intactos el grafo, la precisión
y el bloqueo exclusivo. Retira la variable para desactivarlo.

En el origen multimedia autenticado, comprueba `GET /jobs/ready` antes
de enviar trabajo. Un 503 indica preparación pendiente, un 409 indica
ocupación y un 200 indica que terminó la preparación y el bloqueo estaba
libre al consultar. El POST sigue decidiendo la admisión. La señal no mide
tiempo de inferencia ni garantiza que los pesos estén en VRAM.

### Operación privada con tres nodos

Desde `python/`, ejecuta `python3 -m distributed_runtime.salad_dispatch plan`
para revisar los pesos por fase sin conectar a Salad. Configura tres grupos
independientes de una réplica cada uno. Usa 24 GiB de VRAM por grupo y
24, 24 y 16 GiB de RAM para Qwen4, Cyber y multimedia, respectivamente.
El margen calculado excluye el sistema, las activaciones y la caché de contexto.
Verifica esos consumos en cada máquina antes de admitir tráfico.

Usa dos archivos JSON privados con permisos 0600 fuera del repositorio.
El primero contiene los orígenes HTTPS de Salad en `qwen` y `media`, y la
clave de Salad en `key`. El segundo contiene el origen `cyber` y su token
independiente en `key`. Omite el segundo archivo cuando no uses Cyber.
Reserva esta herramienta al operador. Los clientes siguen usando la pasarela
con consentimiento y contabilidad. Los trabajos compiten por las mismas GPU.
Usa grupos aislados para medir rendimiento. El anfitrión puede leer los datos.

Con el trabajador multimedia actualizado y ambos archivos en rutas privadas:

```sh
python3 -m distributed_runtime.salad_dispatch --config "$GPU_CONFIG" --cyber-config "$CYBER_CONFIG" ready qwen4 cyber image video
python3 -m distributed_runtime.salad_dispatch --config "$GPU_CONFIG" --cyber-config "$CYBER_CONFIG" batch "$BATCH_FILE"
```

El lote es un objeto JSON con una lista `tasks` de hasta 16 objetos con
`model` y `prompt`. Para `image` y `video` añade `out` con una ruta nueva.
Protege la entrada y la salida como contenido privado. Guarda el identificador
emitido antes del envío multimedia y recupera el resultado con `poll --kind
image --job-id UUID --out RUTA` (o `video`) y la misma configuración.
No repitas una generación si se desconoce el resultado.
