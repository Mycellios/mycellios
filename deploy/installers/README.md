# Publicador de instaladores

`mycellios-installer-publisher.service` promueve los instaladores cualificados y conserva la firma Android.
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
