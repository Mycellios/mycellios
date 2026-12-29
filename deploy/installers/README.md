# Publicador de instaladores

`mycellios-installer-publisher.service` promueve los instaladores cualificados y conserva la firma Android.
En cada ciclo lee la versión y valida la identidad del árbol de Agent en `config/agent-release.json`
de `main`. Solo si GitHub devuelve 404 para ese archivo admite el manifiesto de escritorio de
las revisiones anteriores a la separación. Con la versión obtenida consulta directamente
la etiqueta `desktop-v<versión>-windows-preview`. El orden de las publicaciones de GitHub es irrelevante.
Si la etiqueta aún no es pública o falta la confirmación del trabajo `publish`, mantiene el catálogo
anterior y vuelve a comprobarlo en el siguiente ciclo. Antes de cambiar los catálogos verifica de
nuevo la versión. Los commits posteriores que mantienen esa versión permiten continuar la publicación.

En un servidor ya configurado, el servicio lee `/opt/mycellios-installer-publisher/publisher.py` en cada
ejecución. Para actualizar el selector sustituye solo ese archivo de forma atómica, conservando una copia
de la revisión anterior. El mensaje `Installers <versión> already published` en el journal identifica
la versión resuelta cuando ya existe su comprobante.

El aviso de fallo lo lanza systemd (`OnFailure=`) y deja en el journal el resultado y las últimas líneas de la
ejecución fallida.

Instalación en la máquina (root):

```bash
install -m 0755 mycellios-installer-publisher-alert.sh /opt/mycellios-installer-publisher-alert.sh
install -m 0644 mycellios-installer-publisher-alert.service /etc/systemd/system/
install -m 0644 mycellios-installer-publisher.service /etc/systemd/system/
systemctl daemon-reload
```

Comprobación: `systemctl show -p OnFailure mycellios-installer-publisher.service` debe devolver
`mycellios-installer-publisher-alert.service`. El aviso aparece como `mycellios-installer-publisher-alert` en
SigNoz (prioridad `err` el resumen, `info` el detalle).

## Firma de Android antes de los instaladores de escritorio

El trabajo `android-signing-input` de un push admitido a main espera a Android,
a la CI de la revisión y a sus cuatro imágenes. Publica la etiqueta preliminar
`android-signing-v<VERSIÓN>` con el APK sin firmar y sus dos manifiestos.
No instales ese archivo de GitHub. El trabajo registra también las huellas del
APK y del comprobante web en un artefacto de Actions del mismo intento.

El temporizador habitual del firmante busca esa etiqueta si aún falta el conjunto
de escritorio. Comprueba el origen, los trabajos, las huellas, la versión y la
continuidad de la instalación anterior bajo el bloqueo de promoción. La clave
no sale del firmante. Una vez verificadas las firmas v2 y v3 y la descarga,
el comprobante público queda en
`https://www.mycellios.com/downloads/android/releases/<VERSIÓN>/android-signed.json`.
Comprueba la revisión, el certificado habitual, el tamaño y el SHA-256 del APK
antes de una instalación manual. La disponibilidad del APK no acredita que
Jarvis haya promovido esa versión del servidor.

La publicación conjunta vuelve a comprobar los mismos archivos y reutiliza
el APK firmado. Solo ella actualiza los catálogos y publica el archivo fuente.
Si falla la vía anticipada, el conjunto completo sigue teniendo su vía habitual.
No sobrescribas archivos si cambia una huella. Conserva la versión y prepara
una nueva siguiendo el procedimiento de recuperación. Si falla la comprobación
de descarga, el siguiente ciclo la reintenta con los mismos bytes.

Para activar el cambio, instala primero el publicador actualizado como se indica
arriba. Comprueba el servicio y conserva el bloqueo, las rutas y los permisos
actuales. Para revertirlo, restaura la copia anterior del publicador y conserva
los archivos versionados y los comprobantes. No modifiques los catálogos a mano.
