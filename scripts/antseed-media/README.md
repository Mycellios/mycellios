# Venta de imagen y vídeo desde Mycellios

El módulo privado exporta la facturación por unidad y un manejador de solicitudes.
No abre puertos ni publica ofertas. Requiere Node con node:sqlite y una base de
datos persistente privada por vendedor, compartida por las dos modalidades.

El servidor de venta debe verificar el comprador y la operación, limitar el
cuerpo de la solicitud y pasar peerId y saleId estables desde el contexto
autenticado. Nunca se toman del cuerpo del comprador. El servidor entrega
solo el método, la ruta y el JSON de generación al manejador junto con esos
identificadores. Configurar origin como https://www.mycellios.com y usar una
credencial exclusiva de la cuenta autorizada con consentimiento vigente.

Antes de habilitar enabled, comprobar el abono al propietario, la entrega y
la capacidad real del grupo. authorizeCapacity debe reservar capacidad para
la venta concreta solo cuando no haya trabajo personal pendiente y quede
margen tras comisiones y coste medido. Si no hay datos recientes, retirar la
oferta y denegar la reserva. Los precios por unidad son 0,012 USD por imagen
y 0,06 USD por vídeo de cinco segundos. Los límites de gasto son 0,01 y 0,05
créditos. Revisar el coste de alquiler por separado.

Llamar a reconcile desde el servidor tras reiniciar o si el comprador se
desconecta. Un estado pendiente bloquea nuevas compras. Si Mycellios no
encuentra la operación, revisar el registro de compra antes de intervenir.
No borrar la base ni reenviar la generación. Las pruebas simuladas no
acreditan pagos ni autorizan el anuncio del servicio.
