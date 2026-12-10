#!/usr/bin/env bash
# Aviso de una ejecución fallida del publicador de instaladores. Lo lanza systemd con OnFailure= y recibe el nombre de
# la unidad que falló. Deja en el journal el resultado exacto y las últimas líneas de esa ejecución, para que la alerta
# («ha fallado un servicio») traiga la causa sin necesidad de entrar en la máquina.
set -u

unit=${1:-mycellios-installer-publisher.service}
result=$(systemctl show -p Result --value "$unit" 2>/dev/null || true)
status=$(systemctl show -p ExecMainStatus --value "$unit" 2>/dev/null || true)
finished=$(systemctl show -p ExecMainExitTimestamp --value "$unit" 2>/dev/null || true)
tag=mycellios-installer-publisher-alert

# Una línea de resumen en err (es lo que dispara el aviso) y el final del log en info: la unidad del aviso entra en la
# lista blanca del colector, así que ambas llegan a SigNoz.
logger -t "$tag" -p user.err -- \
  "$unit falló: result=${result:-?} exit=${status:-?} finished=${finished:-?}"

journalctl -u "$unit" --no-pager --output=cat -n 40 2>/dev/null |
  while IFS= read -r line; do
    [ -n "$line" ] && logger -t "$tag" -p user.info -- "$unit: $line"
  done
