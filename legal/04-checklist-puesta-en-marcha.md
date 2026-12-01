# Checklist antes de poner el asistente en marcha

> Marca cada punto. Si falta alguno, **no** se desvían llamadas reales al asistente.
> `npm run check -- <negocio>` revisa automáticamente los puntos marcados con 🤖.

## Legal y consentimientos
- [ ] **Consentimiento de clonación de voz** firmado por cada persona cuya voz se clona (`01-consentimiento-clonacion-voz.md`) → luego pon `voice.owner_consent_signed: true` 🤖
- [ ] **Aviso de IA** en la primera frase, en todos los idiomas activos (`02-aviso-ia-llamante.md`) 🤖
- [ ] **Texto de privacidad** publicado en la web; `privacy.privacy_url` apunta a él 🤖
- [ ] Nombre legal y NIF del negocio en `privacy.controller` 🤖
- [ ] **Contrato de encargo del tratamiento** (art. 28 RGPD) firmado entre el negocio y tú
- [ ] DPA aceptados: plataforma de voz, Twilio/Telnyx, Google
- [ ] Actividad añadida al registro de actividades de tratamiento del negocio
- [ ] Retención de grabaciones configurada en la plataforma = `privacy.retention_days`
- [ ] Negocio en Cataluña: catalán probado de verdad (con la voz clonada y el modelo TTS elegido)
- [ ] Plantillas de WhatsApp **aprobadas por Meta** (categoría "utility"): confirmación, anulación, recordatorio y mensajes al dueño (`TWILIO_WHATSAPP_*_SID`), o usar SMS

## Datos del negocio
- [ ] Horario, festivos, servicios, precios y duraciones **confirmados por el dueño** (`status.to_confirm` vacío) 🤖
- [ ] FAQs revisadas (`confirmed: true`) 🤖
- [ ] Número de personal/sillas correcto (afecta a cuántas citas caben a la vez)
- [ ] Número del dueño para los resúmenes (`owner.notify_to`) probado: le llega el WhatsApp

## Técnica
- [ ] `.env` con `RECEPTIONIST_MODE=live`, un `WEBHOOK_SECRET` y un `DASHBOARD_SECRET` largos (`openssl rand -hex 24`)
- [ ] Enlace privado del panel enviado solo al dueño (`npm run dashboard-link`)
- [ ] Tareas diarias programadas: borrado de datos, resumen de la mañana y recordatorios (`deploy/README.md` paso 6)
- [ ] Servidor accesible por **HTTPS**; `/health` responde
- [ ] Google Calendar compartido con la cuenta de servicio; una cita de prueba aparece en el calendario del dueño
- [ ] Agente exportado (`npm run export`), pegado en la plataforma, con el secreto en las cabeceras
- [ ] Voz clonada creada, escuchada y **aprobada por el dueño**; `voice.voice_id` relleno 🤖
- [ ] Número comprado (`telephony.ai_number`) 🤖 y desvío **si ocupado / si no contesta** activado en el móvil del dueño (no "desviar siempre")
- [ ] Comprobado: ¿el número de quien llama llega al asistente después del desvío? (si no, el asistente pedirá el móvil)
- [ ] `transfer_number` (si hay transferencia) **no** vuelve a desviar al asistente cuando no contestan (evita bucles)

## Límites de coste y abuso (en el panel de la plataforma)
- [ ] Duración máxima de llamada (`limits.max_call_seconds`)
- [ ] Colgar tras silencio (`limits.silence_timeout_seconds`)
- [ ] Máximo de llamadas simultáneas (`limits.max_concurrent_calls`)
- [ ] Crédito **prepago con recarga automática DESACTIVADA**
- [ ] Llamadas salientes e internacionales desactivadas

## Pruebas (con el dueño delante)
- [ ] 10 llamadas de prueba: reservar, cambiar, anular, pregunta frecuente, pedir hablar con una persona, número oculto, idioma extranjero, broma/spam
- [ ] El resumen de cada llamada llega al dueño y coincide con lo que pasó
- [ ] El dueño sabe cómo **desactivar el desvío** en un minuto si algo va mal

---

## English summary

A go-live checklist. Nothing real is forwarded until every box is ticked; `npm run check` verifies the 🤖 items.
- **Legal:** signed voice-clone consent, AI disclosure first, privacy page live, art. 28 processing agreement, vendor DPAs, matching retention, Catalan tested, Meta-approved WhatsApp template.
- **Business data:** hours, prices, staff and FAQs confirmed by the owner.
- **Technical:** live mode with a strong secret, HTTPS, calendar sharing, exported agent, approved clone, number bought, *conditional* (busy/no-answer) forwarding, caller-ID-after-forwarding checked, no transfer loops.
- **Cost/abuse caps** set in the platform dashboard, with prepaid credit and auto-recharge **off**.
- **Ten scripted test calls** with the owner, who also learns how to switch forwarding off.
