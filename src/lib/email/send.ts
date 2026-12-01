import { readFile } from "node:fs/promises";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { Resend } from "resend";

export type OutboundEmail = { to: string; subject: string; html: string; text: string; attachments?: { filename: string; content: Buffer; contentType: string; contentId?: string }[] };

let logoImage: Promise<Buffer> | undefined;

function getLogoImage() {
  logoImage ??= readFile(join(process.cwd(), "public", "Icon.png"));
  return logoImage;
}

export async function sendEmail(message: OutboundEmail) {
  const provider = process.env.EMAIL_PROVIDER ?? (process.env.RESEND_API_KEY ? "resend" : "smtp");
  const recipient = process.env.EMAIL_TEST_RECIPIENT?.trim() || message.to;
  try {
    const attachments = [
      ...(message.attachments ?? []),
      { filename: "rades-logo.png", content: await getLogoImage(), contentType: "image/png", contentId: "rades-logo" },
    ];
    if (provider === "resend") {
      const key = process.env.RESEND_API_KEY;
      if (!key) return { sent: false as const, reason: "RESEND_API_KEY is not configured." };
      const resend = new Resend(key);
      const { data, error } = await resend.emails.send({ from: process.env.EMAIL_FROM ?? "RADES <onboarding@resend.dev>", to: recipient, subject: message.subject, html: message.html, text: message.text, attachments: attachments.map(attachment => ({ filename: attachment.filename, content: attachment.content, contentType: attachment.contentType, contentId: attachment.contentId })) });
      if (error) { console.error("RADES email delivery failed", error); return { sent: false as const, reason: error.message }; }
      return { sent: true as const, id: data?.id };
    }

    const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD } = process.env;
    if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD) return { sent: false as const, reason: "SMTP_HOST, SMTP_USER, and SMTP_PASSWORD must be configured." };
    const transporter = nodemailer.createTransport({ host: SMTP_HOST, port: Number(SMTP_PORT ?? 465), secure: Number(SMTP_PORT ?? 465) === 465, auth: { user: SMTP_USER, pass: SMTP_PASSWORD } });
    const result = await transporter.sendMail({ from: process.env.EMAIL_FROM ?? SMTP_USER, to: recipient, subject: message.subject, html: message.html, text: message.text, attachments: attachments.map(attachment => ({ filename: attachment.filename, content: attachment.content, contentType: attachment.contentType, cid: attachment.contentId })) });
    return { sent: true as const, id: result.messageId };
  } catch (error) {
    console.error("RADES email provider request failed", error);
    return { sent: false as const, reason: "Email provider request failed." };
  }
}
