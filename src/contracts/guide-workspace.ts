import { pair, type MarketingGuide } from "./guide-lesson.js";

export const workspace: readonly MarketingGuide[] = [
  ...pair("conversations", "start", "chatgpt-dots", {
    title: "Organize conversations", description: "Keep separate threads for research, drafts and decisions.",
    sections: [
      { title: "Start a fresh chat", paragraphs: ["Choose your Mico and start a conversation for one outcome. Put the project and deliverable in your opening message so the automatic title has useful context."] },
      { title: "Name the result", paragraphs: ["Rename the conversation once its scope is clear. Use a name you could find in a crowded sidebar, such as “June launch · email draft”."] },
      { title: "Close the thread", paragraphs: ["Ask for a handover summary. Copy only the decisions that matter into the next chat and check that the Mico understands which version is current."] },
    ],
    sample: "Summarize the agreed decisions, unresolved questions and next action in three bullets.",
  }, {
    title: "Organiza tus conversaciones", description: "Separa la investigación, los borradores y las decisiones.",
    sections: [
      { title: "Abre un chat nuevo", paragraphs: ["Elige tu Mico y abre una conversación para un resultado concreto. Incluye el proyecto y la entrega en el primer mensaje para orientar el título automático."] },
      { title: "Nombra el resultado", paragraphs: ["Renombra la conversación cuando tengas claro el alcance. Usa un nombre fácil de encontrar en la barra lateral, como «Lanzamiento de junio · borrador de correo»."] },
      { title: "Cierra el hilo", paragraphs: ["Pide un resumen de traspaso. Copia solo las decisiones relevantes al chat siguiente y comprueba que el Mico reconoce la versión vigente."] },
    ],
    sample: "Resume en tres puntos las decisiones tomadas, las dudas y el siguiente paso.",
  }),
  ...pair("files", "start", "paperclip", {
    title: "Review a file", description: "Turn a document into a summary you can check against the original.",
    sections: [
      { title: "Prepare a copy", paragraphs: ["Remove private details you do not need. Attach a supported file in chat or paste a short excerpt if attachments are unavailable."] },
      { title: "Ask for evidence", paragraphs: ["Name the exact file and ask the Mico to confirm it can read it. For a long report, ask about one section at a time."] },
      { title: "Check the source", paragraphs: ["Compare each conclusion with the cited passage. If a page is missing, send that page separately instead of accepting an inferred answer."] },
    ],
    sample: "List three conclusions from this document. Quote one short supporting sentence for each and flag missing evidence.",
  }, {
    title: "Revisa un archivo", description: "Convierte un documento en un resumen que puedas contrastar con el original.",
    sections: [
      { title: "Prepara una copia", paragraphs: ["Quita los datos privados que sobren. Adjunta un archivo compatible en el chat o pega un fragmento si no puedes enviar adjuntos."] },
      { title: "Pide referencias", paragraphs: ["Indica el nombre del archivo y pide al Mico que confirme que puede leerlo. Si es un informe largo, pregunta por una sección cada vez."] },
      { title: "Contrasta el resultado", paragraphs: ["Contrasta cada conclusión con el fragmento citado. Si falta una página, envíala por separado para evitar respuestas basadas en suposiciones."] },
    ],
    sample: "Extrae tres conclusiones de este documento. Cita una frase breve que respalde cada una y señala dónde falten pruebas.",
  }),
  ...pair("projects", "start", "journal", {
    title: "Plan a project", description: "Give your Mico a brief it can turn into milestones.",
    sections: [
      { title: "Define the finish line", paragraphs: ["Write down one deliverable, a deadline and a way to judge success. Separate firm constraints from ideas the Mico can challenge."] },
      { title: "Break down the work", paragraphs: ["Ask for a plan before authorizing actions. Identify dependencies and assign a person to review each handoff."] },
      { title: "Keep context together", paragraphs: ["Group related Micos in a folder. Keep the latest brief in the relevant conversation and share changes explicitly with other Micos."] },
    ],
    sample: "Plan a product demo for Friday. Give me three milestones, dependencies and one acceptance test per milestone. Wait for approval.",
  }, {
    title: "Planifica un proyecto", description: "Convierte un encargo en hitos que puedas revisar con tu Mico.",
    sections: [
      { title: "Define la entrega", paragraphs: ["Escribe una entrega, una fecha límite y una forma de evaluar el resultado. Separa los requisitos de las ideas que el Mico puede cuestionar."] },
      { title: "Divide el trabajo", paragraphs: ["Pide un plan antes de autorizar acciones. Identifica las dependencias y asigna una persona para revisar cada entrega."] },
      { title: "Agrupa el contexto", paragraphs: ["Agrupa los Micos relacionados en una carpeta. Guarda el encargo actualizado en la conversación correspondiente y comunica los cambios a los demás Micos."] },
    ],
    sample: "Planifica una demo para el viernes. Propón tres hitos con dependencias y una prueba de aceptación por hito. Espera mi aprobación.",
  }),
  ...pair("local-models", "models", "desktop", {
    title: "Use a local model", description: "Check whether a Mico can work on your computer.",
    sections: [
      { title: "Check the computer", paragraphs: ["Open Desktop on the computer hosting the model. Confirm the model runs there and the computer is connected to your workspace."] },
      { title: "Select the connection", paragraphs: ["Choose a Mico assigned to this computer and select an available local model. Check the selected provider before sharing files. Installing Desktop alone does not make requests local."] },
      { title: "Test availability", paragraphs: ["Send a short message and check activity on the host. If the message waits for the computer, wake it and reconnect before resending."] },
    ],
    sample: "Reply with the word Ready. Do not use any tools.",
  }, {
    title: "Usa un modelo local", description: "Comprueba si un Mico puede trabajar en tu equipo.",
    sections: [
      { title: "Comprueba el equipo", paragraphs: ["Abre la aplicación de escritorio en el equipo que aloja el modelo. Comprueba que el modelo funciona allí y que el equipo está conectado a tu espacio."] },
      { title: "Elige la conexión", paragraphs: ["Elige un Mico asignado a este equipo y selecciona un modelo local disponible. Revisa el proveedor antes de compartir archivos. Instalar la aplicación por sí solo no garantiza una ejecución local."] },
      { title: "Prueba la disponibilidad", paragraphs: ["Envía un mensaje breve y comprueba la actividad del equipo. Si el mensaje queda en espera, reactiva el ordenador y comprueba la conexión antes de reenviar."] },
    ],
    sample: "Responde con la palabra Listo. No uses herramientas.",
  }),
  ...pair("images", "models", "muse", {
    title: "Create an image", description: "Describe the subject, framing and style before generating.",
    sections: [
      { title: "Check image support", paragraphs: ["Select a connection with image generation enabled. Check its price and available formats before requesting a single draft."] },
      { title: "Compose the scene", paragraphs: ["Start with a subject and a setting. Add a viewing angle, a color palette and space for any text you plan to add later."] },
      { title: "Refine one detail", paragraphs: ["Inspect the composition at its final display size. Change one instruction per revision and review the cost before generating another image."] },
    ],
    sample: "Create a wide print of a lighthouse at dusk, seen from sea level. Indigo ink, golden windows, open sky on the left, no text.",
  }, {
    title: "Crea una imagen", description: "Define el motivo, el encuadre y el estilo antes de generar.",
    sections: [
      { title: "Comprueba la compatibilidad", paragraphs: ["Selecciona una conexión con generación de imágenes habilitada. Comprueba el precio y los formatos disponibles antes de pedir un borrador."] },
      { title: "Compón la escena", paragraphs: ["Empieza por el motivo y el entorno. Añade un ángulo de cámara, una paleta y espacio para el texto que quieras incorporar después."] },
      { title: "Ajusta un detalle", paragraphs: ["Revisa la composición al tamaño en que se mostrará. Cambia una instrucción por revisión y comprueba el coste antes de generar otra imagen."] },
    ],
    sample: "Crea una estampa panorámica de un faro al anochecer visto desde el mar. Tinta índigo, ventanas doradas, cielo libre a la izquierda y sin texto.",
  }),
  ...pair("video", "models", "restream", {
    title: "Make a short video", description: "Plan a single shot and review the generation request.",
    sections: [
      { title: "Choose the format", paragraphs: ["Check that your connection offers video. Choose a supported duration and orientation for the intended screen. Confirm any quoted price before proceeding."] },
      { title: "Direct the shot", paragraphs: ["Describe the starting frame, one action and the final frame. Use one camera movement so the result is easy to assess."] },
      { title: "Review the result", paragraphs: ["Play the whole clip and inspect the ending. If a job is pending, check its status before requesting another paid generation."] },
    ],
    sample: "One continuous shot. A paper boat crosses a puddle. The camera follows slowly until the boat stops beside a yellow leaf.",
  }, {
    title: "Crea un vídeo corto", description: "Prepara un plano y revisa la solicitud de generación.",
    sections: [
      { title: "Elige el formato", paragraphs: ["Comprueba que tu conexión ofrece vídeo. Elige una duración y una orientación compatibles con la pantalla de destino. Confirma el precio antes de seguir."] },
      { title: "Dirige el plano", paragraphs: ["Describe el primer fotograma, una acción y el fotograma final. Usa un único movimiento de cámara para evaluar mejor el resultado."] },
      { title: "Revisa el resultado", paragraphs: ["Reproduce el clip completo y revisa el final. Si hay una tarea pendiente, comprueba su estado antes de solicitar otra generación de pago."] },
    ],
    sample: "Un plano continuo. Un barco de papel cruza un charco. La cámara lo sigue despacio hasta que se detiene junto a una hoja amarilla.",
  }),
  ...pair("voice", "models", "hermes-agent", {
    title: "Talk to a Mico", description: "Choose between dictating a message and a live call.",
    sections: [
      { title: "Choose a mode", paragraphs: ["Use dictation for a message you can edit. For a conversation, check whether calls are enabled and preview available voices in Settings."] },
      { title: "Test the microphone", paragraphs: ["Allow microphone access for the session. Check the selected input and the cost of the voice service. Dictation may use account Credits."] },
      { title: "End the session", paragraphs: ["Check names and dates in the transcript before sending dictated text. End a live call when finished and review usage in your wallet."] },
    ],
    sample: "Help me rehearse a presentation. Ask one question at a time and wait for my answer.",
  }, {
    title: "Habla con un Mico", description: "Elige entre dictar un mensaje y mantener una llamada.",
    sections: [
      { title: "Elige el modo", paragraphs: ["Usa el dictado para redactar un mensaje editable. Para conversar, comprueba si tienes llamadas habilitadas y escucha las voces en Ajustes."] },
      { title: "Prueba el micrófono", paragraphs: ["Permite el acceso al micrófono durante la sesión. Comprueba la entrada de audio y el coste del servicio de voz. El dictado puede consumir Créditos."] },
      { title: "Termina la sesión", paragraphs: ["Revisa los nombres y fechas del texto dictado antes de enviarlo. Al terminar una llamada, cuelga y revisa el consumo en el monedero."] },
    ],
    sample: "Ayúdame a ensayar una presentación. Haz una pregunta cada vez y espera mi respuesta.",
  }),
  ...pair("backups", "models", "choose", {
    title: "Set up backup models", description: "Decide what happens if the first model fails.",
    sections: [
      { title: "Choose the primary model", paragraphs: ["Open Models in Settings. Check which connection normally handles the task and which features it needs, such as reading an image."] },
      { title: "Order the alternatives", paragraphs: ["Place a compatible model first in the backup order. Check whether backups may spend Credits and review the shared daily limit."] },
      { title: "Check a fallback", paragraphs: ["If a backup takes over, verify the provider and review both requests in the wallet. The original request may also incur costs."] },
    ],
    sample: "Primary model · Required tools · Backup order · Paid backups allowed · Daily limit",
  }, {
    title: "Configura modelos de respaldo", description: "Decide qué ocurre si falla el primer modelo.",
    sections: [
      { title: "Elige el modelo principal", paragraphs: ["Abre Modelos en Ajustes. Comprueba qué conexión utiliza la tarea normalmente y qué funciones necesita, como leer una imagen."] },
      { title: "Ordena las alternativas", paragraphs: ["Coloca un modelo compatible al principio del orden de respaldo. Comprueba si los respaldos pueden gastar Créditos y revisa el límite diario compartido."] },
      { title: "Revisa una sustitución", paragraphs: ["Si entra un respaldo, verifica el proveedor y revisa ambas solicitudes en el monedero. La solicitud original también puede generar costes."] },
    ],
    sample: "Modelo principal · Herramientas necesarias · Orden de respaldo · Permiso de gasto · Límite diario",
  }),
];
