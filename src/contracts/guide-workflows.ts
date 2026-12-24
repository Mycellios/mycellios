import { pair, type MarketingGuide } from "./guide-lesson.js";

export const workflows: readonly MarketingGuide[] = [
  ...pair("routines", "automation", "buffer", {
    title: "Schedule a routine", description: "Turn a recurring check into a short report.",
    sections: [
      { title: "Start with a manual run", paragraphs: ["Choose a Mico that can read the required information. Test the instruction in chat with a small sample and check the result."] },
      { title: "Set the schedule", paragraphs: ["Create a routine in Routines. Set a frequency and check the time zone. Specify what to do if there is nothing new."] },
      { title: "Review the first run", paragraphs: ["Check the first scheduled report and its usage. Pause the routine before changing its scope or creating another one for the same task."] },
    ],
    sample: "Summarize open tasks due today. List the owner and next step. If none are due, say so. Do not edit tasks.",
  }, {
    title: "Programa una rutina", description: "Convierte una revisión periódica en un informe breve.",
    sections: [
      { title: "Empieza con una prueba manual", paragraphs: ["Elige un Mico con acceso de lectura a la información necesaria. Prueba la instrucción en el chat con una muestra pequeña y revisa el resultado."] },
      { title: "Fija el horario", paragraphs: ["Crea una rutina en Rutinas. Define la frecuencia y revisa la zona horaria. Indica qué hacer si no hay novedades."] },
      { title: "Revisa la primera ejecución", paragraphs: ["Revisa el primer informe programado y su consumo. Pausa la rutina antes de cambiar su alcance o crear otra para la misma tarea."] },
    ],
    sample: "Resume las tareas abiertas que vencen hoy. Indica responsable y siguiente paso. Si no vence ninguna, dilo. No edites tareas.",
  }),
  ...pair("integrations", "automation", "composio-connect", {
    title: "Connect an app", description: "Link a service and test its permissions with a read-only task.",
    sections: [
      { title: "Find the service", paragraphs: ["Search Integrations for the app by name. For connections through Composio, use the sign-in option and confirm the account you want to connect."] },
      { title: "Check permissions", paragraphs: ["Read which data the app can access and what it may change. Stop if the permissions exceed the task you want to delegate."] },
      { title: "Verify a result", paragraphs: ["Ask for one known item, then compare the reply with the original app. Check the selected account if the item is missing."] },
    ],
    sample: "Find the spreadsheet named Demo in my connected Google Sheets account. Only report its title. Do not change anything.",
  }, {
    title: "Conecta una aplicación", description: "Vincula un servicio y prueba sus permisos con una consulta de lectura.",
    sections: [
      { title: "Encuentra el servicio", paragraphs: ["Busca la aplicación por nombre en Integraciones. Para conexiones mediante Composio, inicia sesión y confirma la cuenta que quieres vincular."] },
      { title: "Revisa los permisos", paragraphs: ["Lee a qué datos puede acceder y qué puede modificar. Detente si los permisos superan el alcance de la tarea que quieres delegar."] },
      { title: "Comprueba el resultado", paragraphs: ["Pide un elemento conocido y compara la respuesta con la aplicación original. Comprueba la cuenta seleccionada si no aparece."] },
    ],
    sample: "Busca la hoja Demo en mi cuenta conectada de Google Sheets. Indica solo el título. No modifiques nada.",
  }),
  ...pair("memory", "automation", "instinct", {
    title: "Manage memory", description: "Decide which preferences should carry into future work.",
    sections: [
      { title: "Pick a useful preference", paragraphs: ["Choose a stable instruction such as a report format. Keep passwords and private details out of the example."] },
      { title: "Check memory settings", paragraphs: ["Check whether automatic memory is available and enabled. Tell the Mico which preference applies and when it should be used."] },
      { title: "Verify in another chat", paragraphs: ["Ask for a new report with the same Mico. If the format is missing, include it explicitly in the task and review your memory settings."] },
    ],
    sample: "For weekly reports, use three headings in this order: results, risks and next steps.",
  }, {
    title: "Gestiona la memoria", description: "Decide qué preferencias quieres reutilizar en otras tareas.",
    sections: [
      { title: "Elige una preferencia útil", paragraphs: ["Elige una instrucción estable, como el formato de un informe. Evita incluir contraseñas y datos privados en el ejemplo."] },
      { title: "Revisa los ajustes de memoria", paragraphs: ["Comprueba si la memoria automática está disponible y activada. Indica al Mico qué preferencia se aplica y en qué casos."] },
      { title: "Comprueba otro chat", paragraphs: ["Pide otro informe al mismo Mico. Si falta el formato, inclúyelo directamente en la tarea y revisa los ajustes de memoria."] },
    ],
    sample: "En los informes semanales usa estos tres apartados en orden: resultados, riesgos y próximos pasos.",
  }),
  ...pair("wallet", "network", "rewards", {
    title: "Read your wallet", description: "Distinguish reserved Credits from settled charges.",
    sections: [
      { title: "Start with the balance", paragraphs: ["Open the wallet for the account that sent the request. Note the available balance and look for pending reservations."] },
      { title: "Match a transaction", paragraphs: ["Compare the time and amount with the task. A reservation sets funds aside while usage is verified. Do not add it to the final charge."] },
      { title: "Investigate a discrepancy", paragraphs: ["If the final receipt is missing, record the time and request reference before contacting support. Avoid sending the paid request again while its status is unclear."] },
    ],
    sample: "Date · Task · Reserved amount · Final charge · Pending balance",
  }, {
    title: "Consulta tu monedero", description: "Distingue las reservas de Créditos de los cargos definitivos.",
    sections: [
      { title: "Empieza por el saldo", paragraphs: ["Abre el monedero de la cuenta que envió la solicitud. Anota el saldo disponible y busca reservas pendientes."] },
      { title: "Identifica un movimiento", paragraphs: ["Compara la hora y el importe con la tarea. La reserva aparta fondos mientras se verifica el consumo. Evita sumarla al cargo final."] },
      { title: "Investiga una diferencia", paragraphs: ["Si falta el recibo final, anota la hora y la referencia antes de contactar con soporte. Evita repetir la solicitud de pago mientras su estado siga sin aclararse."] },
    ],
    sample: "Fecha · Tarea · Importe reservado · Cargo final · Saldo pendiente",
  }),
  ...pair("costs", "network", "pricing", {
    title: "Estimate AI costs", description: "Compare two models using the same workload.",
    sections: [
      { title: "Measure a typical task", paragraphs: ["Use a recent request to estimate input and output tokens separately. Multiply both counts by your expected number of requests."] },
      { title: "Enter comparable rates", paragraphs: ["Open the pricing estimator. Use rates for the same unit and currency. For 100 requests of 2,000 input tokens each, enter 0.2 million input tokens."] },
      { title: "Compare with actual usage", paragraphs: ["Repeat with the second model. Check which fees and media are included and compare your estimate with a settled wallet transaction."] },
    ],
    sample: "100 requests × 2,000 input tokens = 0.2M input. 100 × 500 output tokens = 0.05M output.",
  }, {
    title: "Estima el coste de la IA", description: "Compara dos modelos con la misma carga de trabajo.",
    sections: [
      { title: "Mide una tarea habitual", paragraphs: ["Usa una solicitud reciente para estimar por separado los tokens de entrada y salida. Multiplica ambas cifras por las solicitudes previstas."] },
      { title: "Introduce tarifas comparables", paragraphs: ["Abre la calculadora de precios. Usa tarifas con la misma unidad y moneda. Para 100 solicitudes de 2000 tokens de entrada, introduce 0,2 millones de tokens de entrada."] },
      { title: "Contrasta el consumo real", paragraphs: ["Repite el cálculo con el segundo modelo. Comprueba las comisiones y modalidades incluidas y contrasta la estimación con un movimiento liquidado."] },
    ],
    sample: "100 solicitudes × 2000 tokens de entrada = 0,2 M de entrada. 100 × 500 tokens de salida = 0,05 M de salida.",
  }),
  ...pair("api", "dev", "api", {
    title: "Send an API request", description: "Test chat completions from a terminal with curl.",
    sections: [
      { title: "Prepare the request", paragraphs: ["Use a terminal with curl and an authorized API key already configured in MYCELLIOS_API_KEY. Select an available chat model and check its price."] },
      { title: "Send a short message", paragraphs: ["Replace MODEL_ID with the exact model identifier. Run the example once. The command reads your key from the environment."] },
      { title: "Read the response", paragraphs: ["Find the first message in choices. If the request fails, record the HTTP status and the error text without copying authorization headers."] },
    ],
    sample: "curl",
  }, {
    title: "Envía una petición a la API", description: "Prueba el chat desde una terminal con curl.",
    sections: [
      { title: "Prepara la solicitud", paragraphs: ["Usa una terminal con curl y una clave de API autorizada ya configurada en MYCELLIOS_API_KEY. Elige un modelo de chat disponible y revisa su precio."] },
      { title: "Envía un mensaje breve", paragraphs: ["Sustituye MODEL_ID por el identificador exacto del modelo. Ejecuta el ejemplo una vez. El comando lee tu clave desde el entorno."] },
      { title: "Lee la respuesta", paragraphs: ["Busca el primer mensaje en choices. Si falla la solicitud, anota el estado HTTP y el texto del error sin copiar las cabeceras de autorización."] },
    ],
    sample: "curl",
  }),
  ...pair("python", "dev", "devin", {
    title: "Use the Python SDK", description: "Connect an OpenAI-compatible client to Mycellios.",
    sections: [
      { title: "Prepare Python", paragraphs: ["In a project environment, install the openai package with python -m pip install openai. Make MYCELLIOS_API_KEY available to the Python process."] },
      { title: "Configure the client", paragraphs: ["Save the example as hello.py. Keep the Mycellios base URL and replace MODEL_ID with a chat model you can use. Review its price first."] },
      { title: "Run the script", paragraphs: ["Run python hello.py in the same environment. Check the printed message. If the package is missing, verify which Python interpreter your terminal uses."] },
    ],
    sample: "Python",
  }, {
    title: "Usa el SDK de Python", description: "Conecta un cliente compatible con OpenAI a Mycellios.",
    sections: [
      { title: "Prepara Python", paragraphs: ["En el entorno del proyecto instala el paquete openai con python -m pip install openai. Asegúrate de que el proceso de Python tiene acceso a MYCELLIOS_API_KEY."] },
      { title: "Configura el cliente", paragraphs: ["Guarda el ejemplo como hello.py. Mantén la URL base de Mycellios y cambia MODEL_ID por un modelo de chat disponible. Revisa antes su precio."] },
      { title: "Ejecuta el programa", paragraphs: ["Ejecuta python hello.py en el mismo entorno. Comprueba el mensaje impreso. Si falta el paquete, revisa qué intérprete de Python utiliza la terminal."] },
    ],
    sample: "Python",
  }),
  ...pair("javascript", "dev", "manus", {
    title: "Use the JavaScript SDK", description: "Call Mycellios from a Node.js server.",
    sections: [
      { title: "Prepare a server project", paragraphs: ["Install the client with npm install openai. Keep MYCELLIOS_API_KEY in the server environment and out of browser code."] },
      { title: "Create a module", paragraphs: ["Save the example as hello.mjs so Node.js can use import and await. Choose an available model, check its cost and replace MODEL_ID."] },
      { title: "Check the output", paragraphs: ["Run node hello.mjs. Confirm the first reply appears in the terminal before integrating the client into your application."] },
    ],
    sample: "JavaScript",
  }, {
    title: "Usa el SDK de JavaScript", description: "Llama a Mycellios desde un servidor Node.js.",
    sections: [
      { title: "Prepara un proyecto de servidor", paragraphs: ["Instala el cliente con npm install openai. Guarda MYCELLIOS_API_KEY en el entorno del servidor y evita incluirla en el código del navegador."] },
      { title: "Crea un módulo", paragraphs: ["Guarda el ejemplo como hello.mjs para usar import y await en Node.js. Elige un modelo disponible, revisa su coste y sustituye MODEL_ID."] },
      { title: "Comprueba la salida", paragraphs: ["Ejecuta node hello.mjs. Confirma que la primera respuesta aparece en la terminal antes de integrar el cliente en tu aplicación."] },
    ],
    sample: "JavaScript",
  }),
  ...pair("api-errors", "dev", "network", {
    title: "Diagnose API errors", description: "Separate configuration issues from a pending request.",
    sections: [
      { title: "Record the failure", paragraphs: ["Keep the time, model identifier, HTTP status and a sanitized error message. Remove keys and private request content from any report."] },
      { title: "Check the configuration", paragraphs: ["For an authorization error, confirm the server uses the intended account and environment. For an unknown model, check its exact ID and availability. The SDK base URL ends in /v1."] },
      { title: "Decide whether to retry", paragraphs: ["A timeout can leave the result unknown. Check the wallet and task status before repeating a paid request. For rate limits, respect the indicated wait time."] },
    ],
    sample: "Time · Endpoint · Model · HTTP status · Request reference · Sanitized error",
  }, {
    title: "Diagnostica errores de API", description: "Distingue un problema de configuración de una solicitud pendiente.",
    sections: [
      { title: "Anota el fallo", paragraphs: ["Guarda la hora, el modelo, el estado HTTP y el error sin datos privados. Elimina claves y contenido confidencial de cualquier informe."] },
      { title: "Revisa la configuración", paragraphs: ["Si falla la autorización, confirma la cuenta y el entorno del servidor. Si el modelo es desconocido, comprueba su identificador y disponibilidad. La URL base del SDK termina en /v1."] },
      { title: "Decide si debes reintentar", paragraphs: ["Un tiempo de espera agotado puede dejar el resultado sin confirmar. Consulta el monedero y la tarea antes de repetir una solicitud de pago. Si hay un límite de frecuencia, respeta la espera indicada."] },
    ],
    sample: "Hora · Ruta · Modelo · Estado HTTP · Referencia de solicitud · Error sin datos privados",
  }),
];
