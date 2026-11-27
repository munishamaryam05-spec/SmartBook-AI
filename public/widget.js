(function (globalScope) {
  'use strict';

  var DEFAULT_COLOR = '#0f766e';
  var DEFAULT_CLINIC = 'SmartBook Clinic';
  var DEFAULT_WELCOME = 'Book your appointment or chat with our AI receptionist.';

  var LANGUAGES = [
    { code: 'en', label: 'English' },
    { code: 'kn', label: 'ಕನ್ನಡ' },
    { code: 'ml', label: 'മലയാളം' },
    { code: 'hi', label: 'हिन्दी' },
    { code: 'ta', label: 'தமிழ்' },
  ];

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeColor(value) {
    var trimmed = String(value || '').trim();
    return /^#[0-9a-fA-F]{3,6}$/.test(trimmed) ? trimmed : DEFAULT_COLOR;
  }

  function sanitizeUrl(value) {
    var trimmed = String(value || '').trim();
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed) || trimmed.charAt(0) === '/') {
      return trimmed;
    }
    return '';
  }

  function sanitizeText(value, fallback, maxLen) {
    var trimmed = String(value || '').trim();
    if (!trimmed) return fallback;
    return trimmed.slice(0, maxLen || 120);
  }

  function tomorrowIso() {
    var d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  }

  function formatTime12(hhmm) {
    if (!hhmm) return '';
    var parts = String(hhmm).split(':');
    var h = Number(parts[0]);
    var m = Number(parts[1] || 0);
    var suffix = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    return h12 + ':' + String(m).padStart(2, '0') + ' ' + suffix;
  }

  function createStyles(primaryColor, position) {
    var isLeft = position === 'bottom-left';
    return (
      ':host{all:initial;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;}' +
      '*,*::before,*::after{box-sizing:border-box;}' +
      '.sb-launcher{position:fixed;bottom:20px;' + (isLeft ? 'left:20px;' : 'right:20px;') + 'z-index:2147483000;display:flex;align-items:center;gap:10px;background:' + primaryColor + ';color:#fff;border:none;border-radius:999px;padding:12px 18px;font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 12px 30px rgba(15,23,42,.22);transition:transform .15s ease;}' +
      '.sb-launcher:hover{transform:translateY(-1px);}' +
      '.sb-panel{position:fixed;bottom:80px;' + (isLeft ? 'left:20px;' : 'right:20px;') + 'z-index:2147483000;width:400px;max-width:calc(100vw - 24px);max-height:82vh;display:none;flex-direction:column;background:#ffffff;border-radius:18px;border:1px solid #e2e8f0;box-shadow:0 24px 60px rgba(15,23,42,.24);overflow:hidden;}' +
      '.sb-panel.open{display:flex;}' +
      '.sb-panel.inline{position:relative;bottom:auto;left:auto;right:auto;display:flex;width:100%;max-width:460px;max-height:700px;}' +
      '.sb-header{background:#0f213d;color:#fff;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:10px;}' +
      '.sb-brand{display:flex;align-items:center;gap:10px;min-width:0;}' +
      '.sb-logo{width:32px;height:32px;border-radius:8px;object-fit:cover;background:#fff;padding:2px;}' +
      '.sb-title{font-size:14px;font-weight:700;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}' +
      '.sb-sub{font-size:11px;color:#99f6e4;margin:2px 0 0;}' +
      '.sb-close{background:rgba(255,255,255,.14);border:none;color:#fff;width:28px;height:28px;border-radius:8px;cursor:pointer;font-size:16px;line-height:1;}' +
      '.sb-tabs{display:flex;background:#f8fafc;border-bottom:1px solid #e2e8f0;padding:6px;gap:6px;}' +
      '.sb-tab{flex:1;border:none;background:transparent;padding:8px 10px;border-radius:10px;font-size:12px;font-weight:600;color:#475569;cursor:pointer;}' +
      '.sb-tab.active{background:' + primaryColor + ';color:#fff;}' +
      '.sb-body{padding:14px 16px;overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:12px;background:#fff;}' +
      '.sb-card{border:1px solid #e2e8f0;border-radius:12px;padding:12px;background:#f8fafc;}' +
      '.sb-label{display:block;font-size:11px;font-weight:700;color:#334155;margin-bottom:4px;text-transform:uppercase;letter-spacing:.03em;}' +
      '.sb-input,.sb-select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #cbd5e1;font-size:13px;background:#fff;color:#0f172a;}' +
      '.sb-btn{width:100%;padding:9px 12px;border:none;border-radius:10px;background:' + primaryColor + ';color:#fff;font-size:13px;font-weight:600;cursor:pointer;}' +
      '.sb-btn:disabled{opacity:.55;cursor:not-allowed;}' +
      '.sb-btn-outline{background:#fff;color:#0f172a;border:1px solid #cbd5e1;}' +
      '.sb-btn-danger{background:#be123c;color:#fff;}' +
      '.sb-btn-warn{background:#b45309;color:#fff;}' +
      '.sb-slots{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;}' +
      '.sb-slot{border:1px solid #cbd5e1;background:#fff;border-radius:10px;padding:8px;text-align:left;cursor:pointer;font-size:12px;}' +
      '.sb-slot:hover,.sb-slot.selected{border-color:' + primaryColor + ';background:#f0fdfa;}' +
      '.sb-badge{display:inline-block;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:600;background:#ccfbf1;color:#115e59;}' +
      '.sb-alert{padding:10px 12px;border-radius:10px;font-size:12px;line-height:1.45;}' +
      '.sb-alert-info{background:#eef2ff;color:#1e1b4b;border:1px solid #c7d2fe;}' +
      '.sb-alert-warn{background:#fffbeb;color:#78350f;border:1px solid #fde68a;}' +
      '.sb-alert-err{background:#fff1f2;color:#881337;border:1px solid #fecdd3;}' +
      '.sb-alert-ok{background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;}' +
      '.sb-row{display:flex;gap:8px;}' +
      '.sb-chat-list{display:flex;flex-direction:column;gap:8px;min-height:220px;max-height:330px;overflow-y:auto;}' +
      '.sb-msg{padding:9px 12px;border-radius:12px;font-size:13px;line-height:1.45;max-width:88%;white-space:pre-wrap;}' +
      '.sb-msg.user{align-self:flex-end;background:' + primaryColor + ';color:#fff;}' +
      '.sb-msg.assistant{align-self:flex-start;background:#f1f5f9;color:#0f172a;border:1px solid #e2e8f0;}' +
      '@media (max-width:520px){.sb-panel{width:calc(100vw - 16px);right:8px !important;left:8px !important;bottom:76px;max-height:84vh;}}'
    );
  }

  function createWidgetInstance(options) {
    var apiBase = String(options.apiBase || '').replace(/\/$/, '');
    var clinicName = sanitizeText(options.clinicName, DEFAULT_CLINIC, 80);
    var welcomeMessage = sanitizeText(options.welcomeMessage, DEFAULT_WELCOME, 180);
    var primaryColor = sanitizeColor(options.primaryColor);
    var logoUrl = sanitizeUrl(options.logoUrl);
    var position = options.position === 'bottom-left' ? 'bottom-left' : 'bottom-right';
    var adapterId = sanitizeText(options.adapterId, 'local-clinic', 40);
    var requireOtp = options.requireOtp !== false;
    var requirePayment = options.requirePayment !== false;
    var inlineTarget = options.container
      ? typeof options.container === 'string'
        ? document.querySelector(options.container)
        : options.container
      : null;

    var host = document.createElement('div');
    host.setAttribute('data-smartbook-widget', 'true');
    if (inlineTarget) {
      inlineTarget.innerHTML = '';
      inlineTarget.appendChild(host);
    } else {
      document.body.appendChild(host);
    }

    var shadow = host.attachShadow({ mode: 'open' });

    var state = {
      isOpen: Boolean(inlineTarget),
      activeTab: 'guided',
      step: 'select', // select | consent_details | otp | payment | confirmed
      services: [],
      providers: [],
      selectedServiceId: '',
      selectedDate: tomorrowIso(),
      slots: [],
      selectedSlot: null,
      hold: null,
      consent: null,
      fullName: '',
      email: '',
      phone: '',
      otpChallenge: null,
      otpCodeInput: '',
      otpToken: '',
      paymentTx: null,
      booking: null,
      error: '',
      notice: '',
      busy: false,
      // Chat state
      language: 'en',
      chatMessages: [{ role: 'assistant', content: welcomeMessage }],
      chatContext: { language: 'en', adapter_id: adapterId },
      chatInput: '',
      chatSlots: [],
      chatPending: null,
      chatBooking: null,
    };

    function apiFetch(path, opts) {
      var headers = Object.assign({ 'Content-Type': 'application/json' }, (opts && opts.headers) || {});
      return fetch(apiBase + path, Object.assign({}, opts || {}, { headers: headers })).then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok) {
              var err = new Error(data.error || data.message || 'Request failed (' + res.status + ')');
              err.code = data.code;
              err.status = res.status;
              throw err;
            }
            return data;
          });
      });
    }

    function loadCatalogAndSlots() {
      state.busy = true;
      state.error = '';
      render();
      apiFetch('/api/clinic/settings')
        .then(function (cfgRes) {
          var s = cfgRes && cfgRes.settings;
          if (s) {
            if (!options.clinicName && s.clinic_name) clinicName = sanitizeText(s.clinic_name, DEFAULT_CLINIC, 80);
            if (!options.logoUrl && s.logo_url) logoUrl = sanitizeUrl(s.logo_url);
            if (!options.primaryColor && s.primary_color) primaryColor = sanitizeColor(s.primary_color);
            if (!options.welcomeMessage && s.welcome_message) {
              welcomeMessage = sanitizeText(s.welcome_message, DEFAULT_WELCOME, 180);
              if (state.chatMessages.length === 1 && state.chatMessages[0].role === 'assistant') {
                state.chatMessages[0].content = welcomeMessage;
              }
            }
            if (!options.adapterId && s.selected_adapter_id) {
              adapterId = sanitizeText(s.selected_adapter_id, 'local-clinic', 40);
              state.chatContext.adapter_id = adapterId;
            }
          }
        })
        .catch(function () {})
        .then(function () {
          return apiFetch('/api/services?adapterId=' + encodeURIComponent(adapterId));
        })
        .then(function (data) {
          state.services = data.services || [];
          state.providers = data.providers || [];
          if (!state.selectedServiceId && state.services.length > 0) {
            state.selectedServiceId = state.services[0].id;
          }
          if (!state.selectedServiceId) return null;
          return apiFetch(
            '/api/availability?adapterId=' +
              encodeURIComponent(adapterId) +
              '&serviceId=' +
              encodeURIComponent(state.selectedServiceId) +
              '&date=' +
              encodeURIComponent(state.selectedDate)
          );
        })
        .then(function (avail) {
          if (avail) {
            state.slots = (avail.slots && avail.slots.length > 0 ? avail.slots : avail.alternativeSlots) || [];
            if (avail.message && state.slots.length === 0) {
              state.notice = avail.message;
            }
          }
        })
        .catch(function (err) {
          state.error = err.message || 'Unable to load clinic schedule.';
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function refreshSlots() {
      if (!state.selectedServiceId) return;
      state.busy = true;
      state.error = '';
      render();
      apiFetch(
        '/api/availability?adapterId=' +
          encodeURIComponent(adapterId) +
          '&serviceId=' +
          encodeURIComponent(state.selectedServiceId) +
          '&date=' +
          encodeURIComponent(state.selectedDate)
      )
        .then(function (avail) {
          state.slots = (avail.slots && avail.slots.length > 0 ? avail.slots : avail.alternativeSlots) || [];
        })
        .catch(function (err) {
          state.error = err.message;
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function resetGuided() {
      if (state.hold && state.hold.id && state.step !== 'confirmed') {
        apiFetch('/api/slots/hold/' + encodeURIComponent(state.hold.id) + '?adapterId=' + encodeURIComponent(adapterId), {
          method: 'DELETE',
        }).catch(function () {});
      }
      state.step = 'select';
      state.selectedSlot = null;
      state.hold = null;
      state.consent = null;
      state.otpChallenge = null;
      state.otpCodeInput = '';
      state.otpToken = '';
      state.paymentTx = null;
      state.booking = null;
      state.error = '';
      state.notice = '';
      refreshSlots();
    }

    function holdSelectedSlot(slot) {
      state.busy = true;
      state.error = '';
      state.notice = '';
      render();
      apiFetch('/api/slots/hold', {
        method: 'POST',
        body: JSON.stringify({
          adapter_id: adapterId,
          slot_id: slot.slot_id,
          provider_id: slot.provider_id,
          service_id: slot.service_id,
          appointment_date: slot.slot_date,
          start_time: slot.start_time,
        }),
      })
        .then(function (res) {
          state.selectedSlot = slot;
          state.hold = res.hold;
          state.step = 'consent_details';
          state.notice = 'Slot temporarily held until ' + new Date(res.hold.expires_at).toLocaleTimeString() + '.';
        })
        .catch(function (err) {
          state.error = err.message || 'Unable to hold slot.';
          refreshSlots();
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function submitConsentAndProceed(consentAccepted) {
      if (!consentAccepted) {
        state.error = 'Explicit DPDP privacy consent is required before collecting contact details.';
        render();
        return;
      }
      if (!state.fullName.trim() || !state.email.trim() || !state.phone.trim()) {
        state.error = 'Please fill in your full name, email, and phone number.';
        render();
        return;
      }
      state.busy = true;
      state.error = '';
      render();
      apiFetch('/api/consent', {
        method: 'POST',
        body: JSON.stringify({ accepted: true, locale: state.language }),
      })
        .then(function (res) {
          state.consent = res.consent;
          if (requireOtp) {
            return apiFetch('/api/otp/request', {
              method: 'POST',
              body: JSON.stringify({
                phone: state.phone.trim(),
                hold_id: state.hold ? state.hold.id : undefined,
                adapter_id: adapterId,
                channel: 'sms',
              }),
            }).then(function (otpRes) {
              state.otpChallenge = otpRes;
              state.step = 'otp';
              state.notice = 'Test-Mode OTP sent to ' + otpRes.destination_masked + '.';
            });
          }
          return startPaymentOrConfirm();
        })
        .catch(function (err) {
          state.error = err.message;
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function verifyOtpAndProceed() {
      if (!state.otpChallenge || !state.otpCodeInput.trim()) {
        state.error = 'Enter the 6-digit OTP.';
        render();
        return;
      }
      state.busy = true;
      state.error = '';
      render();
      apiFetch('/api/otp/verify', {
        method: 'POST',
        body: JSON.stringify({
          challenge_id: state.otpChallenge.challenge_id,
          otp: state.otpCodeInput.trim(),
        }),
      })
        .then(function (res) {
          state.otpToken = res.verification_token;
          if (requirePayment) {
            return startPaymentStep();
          }
          return finalizeBooking();
        })
        .catch(function (err) {
          state.error = err.message;
          if (err.code === 'OTP_MAX_ATTEMPTS') {
            state.hold = null;
            state.step = 'select';
            refreshSlots();
          }
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function startPaymentStep() {
      return apiFetch('/api/payments/initiate', {
        method: 'POST',
        body: JSON.stringify({
          adapter_id: adapterId,
          service_id: state.selectedSlot.service_id,
          hold_id: state.hold ? state.hold.id : undefined,
        }),
      }).then(function (res) {
        state.paymentTx = res.transaction;
        state.step = 'payment';
        state.notice = 'Razorpay Sandbox order created (' + res.transaction.order_id + ').';
      });
    }

    function startPaymentOrConfirm() {
      if (requirePayment) return startPaymentStep();
      return finalizeBooking();
    }

    function triggerSandboxPayment(outcome) {
      if (!state.paymentTx) return;
      state.busy = true;
      state.error = '';
      render();
      apiFetch('/api/payments/sandbox-checkout', {
        method: 'POST',
        body: JSON.stringify({
          adapter_id: adapterId,
          transaction_id: state.paymentTx.id,
          checkout_token: state.paymentTx.checkout_token,
          outcome: outcome,
        }),
      })
        .then(function (res) {
          state.paymentTx = res.transaction;
          if (res.transaction.status === 'succeeded') {
            return finalizeBooking();
          }
          state.hold = null;
          state.step = 'select';
          state.error =
            'Payment ' +
            res.transaction.status +
            (res.hold_released ? ' — temporary slot hold was automatically released.' : '.');
          refreshSlots();
          return null;
        })
        .catch(function (err) {
          state.error = err.message;
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function finalizeBooking() {
      return apiFetch('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          adapter_id: adapterId,
          service_id: state.selectedSlot.service_id,
          provider_id: state.selectedSlot.provider_id,
          slot_id: state.selectedSlot.slot_id,
          hold_id: state.hold ? state.hold.id : undefined,
          consent_id: state.consent ? state.consent.id : undefined,
          otp_verification_token: state.otpToken || undefined,
          payment_transaction_id: state.paymentTx ? state.paymentTx.id : undefined,
          require_consent: true,
          require_otp: requireOtp,
          require_payment: requirePayment,
          appointment_date: state.selectedSlot.slot_date,
          start_time: state.selectedSlot.start_time,
          full_name: state.fullName.trim(),
          email: state.email.trim(),
          phone: state.phone.trim(),
        }),
      }).then(function (res) {
        state.booking = res.booking;
        state.step = 'confirmed';
        state.notice = 'Appointment confirmed with backend verification!';
      });
    }

    function sendChat(userText, action) {
      if (state.busy) return;
      if (userText) {
        state.chatMessages.push({ role: 'user', content: userText });
        state.chatInput = '';
      }
      state.busy = true;
      state.error = '';
      render();
      apiFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          adapterId: adapterId,
          language: state.language,
          messages: state.chatMessages,
          context: Object.assign({}, state.chatContext, { language: state.language }),
          action: action,
        }),
      })
        .then(function (res) {
          state.chatContext = res.context || state.chatContext;
          state.chatSlots = res.suggestedSlots || [];
          state.chatPending = res.pendingConfirmation || null;
          state.chatBooking = res.bookingResult || null;
          state.chatMessages.push({ role: 'assistant', content: res.reply });
        })
        .catch(function (err) {
          state.error = err.message;
        })
        .finally(function () {
          state.busy = false;
          render();
        });
    }

    function renderGuidedBody() {
      if (state.step === 'select') {
        var svcOpts = state.services
          .map(function (s) {
            var sel = s.id === state.selectedServiceId ? ' selected' : '';
            var fee = s.fee_inr != null ? ' — INR ' + s.fee_inr : '';
            return (
              '<option value="' +
              escapeHtml(s.id) +
              '"' +
              sel +
              '>' +
              escapeHtml(s.service_name + ' (' + s.duration_minutes + 'm' + fee + ')') +
              '</option>'
            );
          })
          .join('');

        var slotsHtml =
          state.slots.length === 0
            ? '<div class="sb-alert sb-alert-warn">No available slots on this date. Try another date.</div>'
            : '<div class="sb-slots">' +
              state.slots
                .slice(0, 8)
                .map(function (sl, idx) {
                  return (
                    '<button type="button" class="sb-slot" data-slot-idx="' +
                    idx +
                    '"><strong>' +
                    escapeHtml(formatTime12(sl.start_time)) +
                    '</strong><br><span style="color:#475569;">' +
                    escapeHtml(sl.provider_name) +
                    '</span></button>'
                  );
                })
                .join('') +
              '</div>';

        return (
          '<div class="sb-card">' +
          '<label class="sb-label">1. Select Service &amp; Date</label>' +
          '<select class="sb-select" id="sb-svc">' +
          svcOpts +
          '</select>' +
          '<input class="sb-input" id="sb-date" type="date" style="margin-top:8px;" value="' +
          escapeHtml(state.selectedDate) +
          '" />' +
          '</div>' +
          '<div><span class="sb-label">2. Click a Slot to Temporarily Hold</span>' +
          slotsHtml +
          '</div>'
        );
      }

      if (state.step === 'consent_details') {
        return (
          '<div class="sb-card">' +
          '<span class="sb-badge">Slot Held: ' +
          escapeHtml(state.selectedSlot.slot_date + ' • ' + formatTime12(state.selectedSlot.start_time)) +
          '</span>' +
          '<div class="sb-alert sb-alert-info" style="margin-top:10px;">' +
          '<strong>Privacy Notice (DPDP Act 2023):</strong> We collect your name, email, and phone solely to hold, verify, and confirm your appointment.' +
          '</div>' +
          '<label style="display:flex;align-items:flex-start;gap:8px;font-size:12px;margin-top:10px;cursor:pointer;">' +
          '<input type="checkbox" id="sb-consent-chk" checked />' +
          '<span>I explicitly consent to the clinic collecting my contact details for booking verification.</span>' +
          '</label>' +
          '<div style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">' +
          '<input class="sb-input" id="sb-name" placeholder="Full Name" value="' +
          escapeHtml(state.fullName) +
          '" />' +
          '<input class="sb-input" id="sb-email" type="email" placeholder="Email Address" value="' +
          escapeHtml(state.email) +
          '" />' +
          '<input class="sb-input" id="sb-phone" placeholder="Phone (+91 ...)" value="' +
          escapeHtml(state.phone) +
          '" />' +
          '<button type="button" class="sb-btn" id="sb-consent-submit"' +
          (state.busy ? ' disabled' : '') +
          '>Consent &amp; Continue</button>' +
          '<button type="button" class="sb-btn sb-btn-outline" id="sb-reset">Release Hold &amp; Change Slot</button>' +
          '</div></div>'
        );
      }

      if (state.step === 'otp') {
        var preview =
          state.otpChallenge && state.otpChallenge.test_otp
            ? '<div class="sb-alert sb-alert-warn" style="margin-top:8px;"><strong>Test-Mode OTP:</strong> <code>' +
              escapeHtml(state.otpChallenge.test_otp) +
              '</code> (SMS/WhatsApp Sandbox)</div>'
            : '';
        return (
          '<div class="sb-card">' +
          '<label class="sb-label">Verify Phone via OTP</label>' +
          preview +
          '<input class="sb-input" id="sb-otp-input" maxlength="6" placeholder="Enter 6-digit OTP" style="margin-top:10px;" value="' +
          escapeHtml(state.otpCodeInput) +
          '" />' +
          '<div style="margin-top:10px;display:flex;flex-direction:column;gap:8px;">' +
          '<button type="button" class="sb-btn" id="sb-otp-verify"' +
          (state.busy ? ' disabled' : '') +
          '>Verify OTP</button>' +
          '<button type="button" class="sb-btn sb-btn-outline" id="sb-reset">Cancel &amp; Release Hold</button>' +
          '</div></div>'
        );
      }

      if (state.step === 'payment' && state.paymentTx) {
        return (
          '<div class="sb-card">' +
          '<span class="sb-badge">Razorpay Sandbox Checkout</span>' +
          '<p style="font-size:13px;margin:10px 0 4px;"><strong>Consultation Fee:</strong> INR ' +
          escapeHtml(state.paymentTx.amount_inr) +
          '</p>' +
          '<p style="font-size:11px;color:#475569;margin:0 0 12px;">Order: ' +
          escapeHtml(state.paymentTx.order_id) +
          ' (Backend HMAC Verified)</p>' +
          '<div style="display:flex;flex-direction:column;gap:8px;">' +
          '<button type="button" class="sb-btn" id="sb-pay-ok"' +
          (state.busy ? ' disabled' : '') +
          '>Pay INR ' +
          escapeHtml(state.paymentTx.amount_inr) +
          ' (Sandbox Success)</button>' +
          '<div class="sb-row">' +
          '<button type="button" class="sb-btn sb-btn-danger" id="sb-pay-fail"' +
          (state.busy ? ' disabled' : '') +
          '>Simulate Failure</button>' +
          '<button type="button" class="sb-btn sb-btn-warn" id="sb-pay-timeout"' +
          (state.busy ? ' disabled' : '') +
          '>Simulate Timeout</button>' +
          '</div></div></div>'
        );
      }

      if (state.step === 'confirmed' && state.booking) {
        return (
          '<div class="sb-alert sb-alert-ok">' +
          '<strong>Booking Confirmed!</strong><br>' +
          'Reference: <strong>' +
          escapeHtml(state.booking.booking_reference) +
          '</strong><br>' +
          escapeHtml(state.booking.service.service_name) +
          ' with ' +
          escapeHtml(state.booking.provider.provider_name) +
          '<br>' +
          escapeHtml(state.booking.appointment_date + ' at ' + formatTime12(state.booking.start_time)) +
          '</div>' +
          '<button type="button" class="sb-btn sb-btn-outline" id="sb-new-booking">Book Another Appointment</button>'
        );
      }

      return '';
    }

    function renderChatBody() {
      var langOpts = LANGUAGES.map(function (l) {
        var sel = l.code === state.language ? ' selected' : '';
        return '<option value="' + l.code + '"' + sel + '>' + escapeHtml(l.label) + '</option>';
      }).join('');

      var msgsHtml = state.chatMessages
        .map(function (m) {
          return '<div class="sb-msg ' + (m.role === 'user' ? 'user' : 'assistant') + '">' + escapeHtml(m.content) + '</div>';
        })
        .join('');

      var slotsHtml =
        state.chatSlots.length > 0
          ? '<div class="sb-slots">' +
            state.chatSlots
              .slice(0, 4)
              .map(function (sl, idx) {
                return (
                  '<button type="button" class="sb-slot" data-chat-slot="' +
                  idx +
                  '"><strong>' +
                  escapeHtml(formatTime12(sl.start_time)) +
                  '</strong><br><span style="color:#475569;">' +
                  escapeHtml(sl.slot_date) +
                  '</span></button>'
                );
              })
              .join('') +
            '</div>'
          : '';

      var pendingHtml = state.chatPending
        ? '<div class="sb-card"><p style="font-size:12px;margin:0 0 8px;">' +
          escapeHtml(state.chatPending.summary) +
          '</p><div class="sb-row"><button type="button" class="sb-btn" id="sb-chat-confirm">Confirm</button><button type="button" class="sb-btn sb-btn-outline" id="sb-chat-decline">Cancel</button></div></div>'
        : '';

      var bookedHtml = state.chatBooking
        ? '<div class="sb-alert sb-alert-ok">Reference: <strong>' +
          escapeHtml(state.chatBooking.booking_reference) +
          '</strong> (' +
          escapeHtml(state.chatBooking.status) +
          ')</div>'
        : '';

      return (
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<span class="sb-badge">Multilingual AI</span>' +
        '<select class="sb-select" id="sb-lang" style="width:auto;padding:4px 8px;font-size:12px;">' +
        langOpts +
        '</select></div>' +
        '<div class="sb-chat-list" id="sb-chat-list">' +
        msgsHtml +
        '</div>' +
        slotsHtml +
        pendingHtml +
        bookedHtml +
        '<form id="sb-chat-form" class="sb-row">' +
        '<input class="sb-input" id="sb-chat-input" placeholder="Ask in EN/KN/ML/HI/TA..." value="' +
        escapeHtml(state.chatInput) +
        '" />' +
        '<button type="submit" class="sb-btn" style="width:auto;padding:8px 14px;"' +
        (state.busy ? ' disabled' : '') +
        '>Send</button></form>'
      );
    }

    function render() {
      var logoHtml = logoUrl
        ? '<img class="sb-logo" src="' + escapeHtml(logoUrl) + '" alt="' + escapeHtml(clinicName) + '" />'
        : '';
      var alerts =
        (state.error ? '<div class="sb-alert sb-alert-err">' + escapeHtml(state.error) + '</div>' : '') +
        (state.notice && !state.error
          ? '<div class="sb-alert sb-alert-info">' + escapeHtml(state.notice) + '</div>'
          : '');

      var launcherHtml = inlineTarget
        ? ''
        : '<button type="button" class="sb-launcher" id="sb-launcher">' +
          '<span>' +
          escapeHtml(state.isOpen ? 'Close Booking' : 'Book Appointment') +
          '</span></button>';

      var panelClass = 'sb-panel' + (inlineTarget ? ' inline' : state.isOpen ? ' open' : '');

      shadow.innerHTML =
        '<style>' +
        createStyles(primaryColor, position) +
        '</style>' +
        launcherHtml +
        '<div class="' +
        panelClass +
        '" role="dialog" aria-label="' +
        escapeHtml(clinicName) +
        ' Booking Widget">' +
        '<div class="sb-header">' +
        '<div class="sb-brand">' +
        logoHtml +
        '<div><p class="sb-title">' +
        escapeHtml(clinicName) +
        '</p><p class="sb-sub">Powered by SmartBook AI</p></div></div>' +
        (inlineTarget ? '' : '<button type="button" class="sb-close" id="sb-close" aria-label="Close">&times;</button>') +
        '</div>' +
        '<div class="sb-tabs">' +
        '<button type="button" class="sb-tab' +
        (state.activeTab === 'guided' ? ' active' : '') +
        '" id="sb-tab-guided">Guided Booking</button>' +
        '<button type="button" class="sb-tab' +
        (state.activeTab === 'chat' ? ' active' : '') +
        '" id="sb-tab-chat">AI Receptionist</button>' +
        '</div>' +
        '<div class="sb-body">' +
        alerts +
        (state.activeTab === 'guided' ? renderGuidedBody() : renderChatBody()) +
        '</div></div>';

      bindEvents();
    }

    function bindEvents() {
      var launcher = shadow.getElementById('sb-launcher');
      if (launcher) {
        launcher.addEventListener('click', function () {
          state.isOpen = !state.isOpen;
          if (state.isOpen && state.services.length === 0) loadCatalogAndSlots();
          else render();
        });
      }
      var closeBtn = shadow.getElementById('sb-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', function () {
          state.isOpen = false;
          render();
        });
      }
      var tabGuided = shadow.getElementById('sb-tab-guided');
      if (tabGuided) {
        tabGuided.addEventListener('click', function () {
          state.activeTab = 'guided';
          render();
        });
      }
      var tabChat = shadow.getElementById('sb-tab-chat');
      if (tabChat) {
        tabChat.addEventListener('click', function () {
          state.activeTab = 'chat';
          render();
        });
      }

      var svcSel = shadow.getElementById('sb-svc');
      if (svcSel) {
        svcSel.addEventListener('change', function (e) {
          state.selectedServiceId = e.target.value;
          refreshSlots();
        });
      }
      var dateInp = shadow.getElementById('sb-date');
      if (dateInp) {
        dateInp.addEventListener('change', function (e) {
          state.selectedDate = e.target.value;
          refreshSlots();
        });
      }

      var slotBtns = shadow.querySelectorAll('[data-slot-idx]');
      slotBtns.forEach(function (btn) {
        btn.addEventListener('click', function () {
          var slot = state.slots[Number(btn.getAttribute('data-slot-idx'))];
          if (slot) holdSelectedSlot(slot);
        });
      });

      var consentSubmit = shadow.getElementById('sb-consent-submit');
      if (consentSubmit) {
        consentSubmit.addEventListener('click', function () {
          var chk = shadow.getElementById('sb-consent-chk');
          state.fullName = shadow.getElementById('sb-name').value;
          state.email = shadow.getElementById('sb-email').value;
          state.phone = shadow.getElementById('sb-phone').value;
          submitConsentAndProceed(Boolean(chk && chk.checked));
        });
      }

      var otpVerify = shadow.getElementById('sb-otp-verify');
      if (otpVerify) {
        otpVerify.addEventListener('click', function () {
          state.otpCodeInput = shadow.getElementById('sb-otp-input').value;
          verifyOtpAndProceed();
        });
      }

      var payOk = shadow.getElementById('sb-pay-ok');
      if (payOk) payOk.addEventListener('click', function () { triggerSandboxPayment('succeeded'); });
      var payFail = shadow.getElementById('sb-pay-fail');
      if (payFail) payFail.addEventListener('click', function () { triggerSandboxPayment('failed'); });
      var payTimeout = shadow.getElementById('sb-pay-timeout');
      if (payTimeout) payTimeout.addEventListener('click', function () { triggerSandboxPayment('timeout'); });

      var resetBtn = shadow.getElementById('sb-reset');
      if (resetBtn) resetBtn.addEventListener('click', resetGuided);
      var newBtn = shadow.getElementById('sb-new-booking');
      if (newBtn) newBtn.addEventListener('click', resetGuided);

      var langSel = shadow.getElementById('sb-lang');
      if (langSel) {
        langSel.addEventListener('change', function (e) {
          state.language = e.target.value;
          state.chatContext.language = state.language;
        });
      }

      var chatForm = shadow.getElementById('sb-chat-form');
      if (chatForm) {
        chatForm.addEventListener('submit', function (e) {
          e.preventDefault();
          var inp = shadow.getElementById('sb-chat-input');
          var val = inp.value.trim();
          if (val) sendChat(val);
        });
      }

      shadow.querySelectorAll('[data-chat-slot]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var slot = state.chatSlots[Number(btn.getAttribute('data-chat-slot'))];
          if (slot) sendChat(null, { type: 'select_slot', slot: slot });
        });
      });

      var chatConfirm = shadow.getElementById('sb-chat-confirm');
      if (chatConfirm) {
        chatConfirm.addEventListener('click', function () {
          sendChat(null, { type: 'confirm_pending' });
        });
      }
      var chatDecline = shadow.getElementById('sb-chat-decline');
      if (chatDecline) {
        chatDecline.addEventListener('click', function () {
          sendChat(null, { type: 'decline_pending' });
        });
      }
    }

    if (inlineTarget) {
      loadCatalogAndSlots();
    } else {
      render();
    }

    return {
      open: function () {
        state.isOpen = true;
        if (state.services.length === 0) loadCatalogAndSlots();
        else render();
      },
      close: function () {
        state.isOpen = false;
        render();
      },
      destroy: function () {
        if (host.parentNode) host.parentNode.removeChild(host);
      },
    };
  }

  // Auto-init from <script data-*> tag
  function autoInitFromScriptTag() {
    var script = document.currentScript;
    if (!script) return;
    var ds = script.dataset || {};
    if (ds.autoInit === 'false') return;
    var init = function () {
      createWidgetInstance({
        apiBase: ds.apiBase || '',
        clinicName: ds.clinicName || '',
        logoUrl: ds.logoUrl || '',
        primaryColor: ds.primaryColor || '',
        position: ds.position || 'bottom-right',
        welcomeMessage: ds.welcomeMessage || '',
        adapterId: ds.adapterId || '',
        requireOtp: ds.requireOtp !== 'false',
        requirePayment: ds.requirePayment !== 'false',
        container: ds.container || '',
      });
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  globalScope.SmartBookWidget = {
    init: createWidgetInstance,
  };

  autoInitFromScriptTag();
})(window);
