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
