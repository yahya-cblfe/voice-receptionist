# Información sobre protección de datos: llamadas atendidas por el asistente de IA

> **BORRADOR. No es asesoramiento jurídico.** Información "por capas": la **1.ª capa** se dice al
> principio de la llamada; la **2.ª capa** (este texto) se publica en la web del negocio, en la página que
> indica `privacy.privacy_url` del archivo de configuración.

## 1.ª capa (hablada, ya en `scripts.privacy_short`)

> «La llamada se graba solo para gestionar tu cita; tienes la información de privacidad en nuestra web.»

Si `privacy.recording` es `false`, quita "se graba" y deja: «Tus datos se usan solo para gestionar tu cita; más información en nuestra web.»

## 2.ª capa (texto para la web)

**Responsable del tratamiento.** [NOMBRE LEGAL], NIF [NIF], [DIRECCIÓN]. Contacto: [EMAIL] / [TELÉFONO].

**Qué datos tratamos cuando llamas.** Tu número de teléfono; tu nombre; lo que nos pides (servicio, día y hora, recados); la **grabación y la transcripción** de la llamada (si se graba); y los mensajes de confirmación que te enviamos por WhatsApp o SMS.

**Para qué y con qué base legal.**

| Finalidad | Base legal (RGPD) |
|---|---|
| Darte cita, cambiarla o anularla y enviarte la confirmación | Aplicación de medidas precontractuales / contrato, art. 6.1.b |
| Pasar tu recado al negocio | Tu solicitud (art. 6.1.b) e interés legítimo en atenderte (art. 6.1.f) |
| Grabar y transcribir la llamada para comprobar lo que se pidió, resolver errores y mejorar el servicio | Interés legítimo (art. 6.1.f). Puedes oponerte: dilo en la llamada y te atendemos sin grabar o dejando un recado |
| Evitar abusos (llamadas repetidas, spam) | Interés legítimo (art. 6.1.f) |

**Asistente de IA.** Te atiende un sistema de inteligencia artificial. No toma decisiones con efectos jurídicos sobre ti ni elabora perfiles. Si algo no lo puede resolver, se lo pasa a una persona.

**Cuánto tiempo guardamos los datos.**
- Grabaciones y transcripciones: **[30] días**, y después se borran.
- Citas: hasta la fecha de la cita y [12] meses después (historial de clientes), salvo obligación legal de conservarlas más tiempo.
- Recados: [6] meses.
- Registro de cada llamada (número, hora, duración y gestiones hechas): los datos personales se borran a los **[30] días**; después solo queda un recuento anónimo (hora, duración, si hubo cita) hasta el informe mensual, como máximo 2 meses.

**Quién trata los datos por nosotros (encargados del tratamiento).**

| Proveedor | Para qué | Dónde |
|---|---|---|
| [ElevenLabs / Retell / Vapi] | Asistente de voz, transcripción | ⚠️ EE. UU. / UE: confírmalo en su DPA |
| [Twilio / Telnyx] | Número de teléfono, SMS, WhatsApp | EE. UU. / UE |
| Meta (WhatsApp Business), vía [Twilio] | Envío de confirmaciones por WhatsApp | EE. UU. / UE |
| Google (Google Calendar) | Agenda de citas | UE / EE. UU. |
| [Hosting del servidor] | Servidor que gestiona las citas | [UE] |
| [TU EMPRESA] | Instalación y mantenimiento | España |

Las transferencias fuera del Espacio Económico Europeo se hacen con las garantías del RGPD: Marco de Privacidad de Datos UE-EE. UU. o cláusulas contractuales tipo (art. 46).

**Tus derechos.** Acceso, rectificación, supresión, oposición, limitación del tratamiento y portabilidad, escribiendo a [EMAIL] con una copia de tu documento de identidad. Si crees que no hemos tratado bien tus datos, puedes reclamar ante la **Agencia Española de Protección de Datos** (www.aepd.es).

---

## Notas para ti (no se publican)

- Firma un **contrato de encargo del tratamiento** (art. 28 RGPD) entre el Negocio (responsable) y tú (encargado). La AEPD tiene un modelo y una guía en aepd.es. Acepta también el DPA de cada plataforma (ElevenLabs/Retell/Vapi, Twilio, Google).
- Añade esta actividad al **registro de actividades de tratamiento** del Negocio.
- Configura en la plataforma la **retención de grabaciones** con los mismos días que pones aquí (`privacy.retention_days`) y, si se puede, el borrado de datos personales en las transcripciones.
- Este servidor guarda en `data/` los registros de llamadas y los recados (y, en modo MOCK, también las citas). `npm run purge` borra lo que supera estos plazos; prográmalo a diario con cron (ver README).

---

## English summary

A two-layer GDPR notice. The **spoken layer** is one sentence in the greeting: the call is recorded only to manage your booking, and the privacy info is on our website.
The **web layer** covers:
- the controller (the business);
- the data (phone, name, request, recording/transcript, confirmations);
- the purposes and legal bases: contract/pre-contract for bookings (6.1.b), legitimate interest for recordings and abuse prevention (6.1.f) with a right to object;
- that there's no automated decision-making;
- retention: recordings 30 days, bookings until the appointment plus 12 months, messages 6 months, call logs anonymised after 30 days and deleted after the monthly report (max ~2 months);
- a processor list with non-EU transfers (DPF or SCCs);
- data-subject rights and the AEPD.

For you: sign an art. 28 processing agreement with the business, accept each vendor's DPA, add the activity to the business's record of processing, and set platform recording retention to match.
