// Sends viewer verification codes.
//   SMTP_URL=smtps://user:pass@smtp.example.com:465   (any SMTP provider: SES, SendGrid, Mailgun, Gmail...)
//   MAIL_FROM="Unifiedtree Documents <no-reply@example.com>"
// Without SMTP_URL it runs in DEV mode: codes are printed to the server console instead of emailed.

function createMailer(env = process.env) {
  const from = env.MAIL_FROM || 'Unifiedtree Documents <no-reply@localhost>';
  if (!env.SMTP_URL) {
    return {
      dev: true,
      async send({ to, subject, text }) {
        console.log(`[mail:dev] To: ${to}\n[mail:dev] Subject: ${subject}\n${text.split('\n').map((l) => `[mail:dev] ${l}`).join('\n')}`);
      },
    };
  }
  const nodemailer = require('nodemailer');
  const transport = nodemailer.createTransport(env.SMTP_URL, { disableFileAccess: true, disableUrlAccess: true });
  return {
    dev: false,
    async send({ to, subject, text }) {
      await transport.sendMail({ from, to, subject, text });
    },
  };
}

module.exports = { createMailer };
