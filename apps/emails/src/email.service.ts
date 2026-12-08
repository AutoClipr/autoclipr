import { Injectable, Logger } from '@nestjs/common';
import { emailConfigFromEnv, type EmailConfig } from './email.config';
import { sendViaResend } from './transports/resend.transport';
import { sendViaSMTP } from './transports/smtp.transport';
import type { SendParams } from './transports/resend.transport';
import { InvoicePdfService } from './pdf/invoice-pdf.service';

import { welcomeTemplate, type WelcomeVars } from './templates/welcome';
import { subscriptionConfirmedTemplate, type SubscriptionConfirmedVars } from './templates/subscription-confirmed';
import { invoiceTemplate, type InvoiceVars } from './templates/invoice';
import { clipReadyTemplate, type ClipReadyVars } from './templates/clip-ready';
import { upgradeRequiredTemplate, type UpgradeRequiredVars } from './templates/upgrade-required';
import { trialExpiringTemplate, type TrialExpiringVars } from './templates/trial-expiring';
import { renewalSuccessTemplate, type RenewalSuccessVars } from './templates/renewal-success';
import { paymentFailedTemplate, type PaymentFailedVars } from './templates/payment-failed';
import { feedbackConfirmationTemplate, type FeedbackConfirmationVars } from './templates/feedback-confirmation';
import { contactConfirmationTemplate, type ContactConfirmationVars } from './templates/contact-confirmation';
import { accountDeletedTemplate, type AccountDeletedVars } from './templates/account-deleted';
import { platformConnectedTemplate, type PlatformConnectedVars } from './templates/platform-connected';
import { adminInvitationTemplate, type AdminInvitationVars } from './templates/admin-invitation';
import { passwordResetTemplate } from './templates/password-reset';
import { affiliateApplicationTemplate, affiliateInquiryTemplate } from './templates/affiliate-application';
import { videoRetentionWarningTemplate, type VideoRetentionWarningVars } from './templates/video-retention-warning';
import { weekendOfferTemplate, type WeekendOfferVars } from './templates/weekend-offer';
import { campaignTemplate, type CampaignVars } from './templates/campaign';
import {
  subscriptionCancelledTemplate,
  subscriptionEndedTemplate,
  cancellationFailedTemplate,
  type SubscriptionCancelledVars,
  type SubscriptionEndedVars,
  type CancellationFailedVars,
} from './templates/subscription-cancellation';
import {
  postPublishedTemplate,
  postFailedTemplate,
  type PostPublishedVars,
  type PostFailedVars,
} from './templates/scheduled-post';
import { autoReplyPausedTemplate, type AutoReplyPausedVars } from './templates/auto-reply-paused';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly config: EmailConfig;

  constructor(private readonly invoicePdf: InvoicePdfService) {
    this.config = emailConfigFromEnv();
    this.logTransportMode();
  }

  private logTransportMode(): void {
    if (this.config.resendApiKey) {
      this.logger.log('Email transport: Resend');
    } else if (this.config.smtpHost) {
      this.logger.log(`Email transport: SMTP (${this.config.smtpHost}:${this.config.smtpPort})`);
    } else {
      this.logger.warn('No email transport configured — emails will be logged only. Set RESEND_API_KEY or SMTP_* env vars.');
    }
  }

  private fromField(): string {
    return `${this.config.fromName} <${this.config.fromAddress}>`;
  }

  private async dispatch(params: SendParams): Promise<void> {
    if (this.config.resendApiKey) {
      await sendViaResend(params, this.config.resendApiKey);
      return;
    }
    if (this.config.smtpHost) {
      await sendViaSMTP(params, this.config);
      return;
    }
    // Dev fallback — log the email content
    this.logger.debug(`[EMAIL DRY-RUN] To: ${params.to} | Subject: ${params.subject}`);
    if (!params.sensitive) this.logger.debug(`[EMAIL DRY-RUN] Text: ${params.text.slice(0, 200)}`);
  }

  /** Swallows errors so email failures never crash the caller */
  private async sendSafe(params: SendParams): Promise<void> {
    try {
      await this.dispatch(params);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to send email to ${params.to}: ${msg}`);
    }
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private firstName(name: string): string {
    return name.trim().split(/\s+/)[0] ?? name.trim();
  }

  // ─── Public send methods ──────────────────────────────────────────────────

  async sendWelcome(to: string, vars: Omit<WelcomeVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = welcomeTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      dashboardUrl: vars.dashboardUrl || `${this.config.appUrl}/dashboard`,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendSubscriptionConfirmed(to: string, vars: Omit<SubscriptionConfirmedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = subscriptionConfirmedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      dashboardUrl: vars.dashboardUrl || `${this.config.appUrl}/dashboard`,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendInvoice(
    to: string,
    vars: Omit<InvoiceVars, 'appUrl' | 'supportEmail'>,
    attachPdf = true,
  ): Promise<void> {
    const { subject, html, text } = invoiceTemplate({
      ...vars,
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });

    let attachments: SendParams['attachments'];
    if (attachPdf) {
      try {
        const pdfBuffer = await this.invoicePdf.generate({
          invoiceNumber: vars.invoiceNumber,
          transactionId: vars.transactionId,
          paymentDate: vars.paymentDate,
          userName: vars.userName,
          userEmail: to,
          planName: vars.planName,
          amount: vars.amount,
          companyName: this.config.fromName,
          companyWebsite: this.config.appUrl,
        });
        attachments = [
          {
            filename: `autoclipr-invoice-${vars.invoiceNumber}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ];
      } catch (err) {
        this.logger.error(`PDF generation failed for invoice ${vars.invoiceNumber}: ${err}`);
      }
    }

    await this.sendSafe({ to, subject, html, text, from: this.fromField(), attachments });
  }

  async sendClipReady(to: string, vars: Omit<ClipReadyVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = clipReadyTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendUpgradeRequired(to: string, vars: Omit<UpgradeRequiredVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = upgradeRequiredTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      upgradeUrl: vars.upgradeUrl || `${this.config.appUrl}/subscription`,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendTrialExpiring(to: string, vars: Omit<TrialExpiringVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = trialExpiringTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      upgradeUrl: vars.upgradeUrl || `${this.config.appUrl}/subscription`,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  /**
   * Notice that Starter-plan videos are about to be deleted.
   *
   * Unlike every other send here this reports whether it worked, because the
   * retention sweep only marks a video as warned once the notice is actually
   * out. Swallowing the failure would let us delete someone's files having
   * never told them.
   */
  async sendVideoRetentionWarning(
    to: string,
    vars: Omit<VideoRetentionWarningVars, 'appUrl' | 'supportEmail'>,
  ): Promise<boolean> {
    const { subject, html, text } = videoRetentionWarningTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      upgradeUrl: vars.upgradeUrl || `${this.config.appUrl}/subscription`,
    });

    try {
      await this.dispatch({ to, subject, html, text, from: this.fromField() });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to send retention warning to ${to}: ${msg}`);
      return false;
    }
  }

  /**
   * Weekend discount offer.
   *
   * Reports success like the retention warning does, rather than using
   * sendSafe: the campaign only stamps a recipient as sent once the email is
   * genuinely out, so a swallowed failure would mark someone contacted who
   * never heard from us — and they would never be retried.
   */
  async sendWeekendOffer(
    to: string,
    vars: Omit<WeekendOfferVars, 'appUrl' | 'supportEmail'>,
  ): Promise<boolean> {
    const { subject, html, text } = weekendOfferTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      upgradeUrl: vars.upgradeUrl || `${this.config.appUrl}/pricing`,
    });

    try {
      await this.dispatch({ to, subject, html, text, from: this.fromField() });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to send weekend offer to ${to}: ${msg}`);
      return false;
    }
  }

  /** Render the weekend offer for an admin preview (nothing is sent). */
  renderWeekendOffer(vars: Omit<WeekendOfferVars, 'appUrl' | 'supportEmail'>): { subject: string; html: string; text: string } {
    return weekendOfferTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      upgradeUrl: vars.upgradeUrl || `${this.config.appUrl}/pricing`,
    });
  }

  /** Render an admin campaign email (used for previews and for sending). */
  renderCampaign(vars: Omit<CampaignVars, 'appUrl' | 'supportEmail'>): { subject: string; html: string; text: string } {
    return campaignTemplate({
      ...vars,
      userName: vars.userName === 'there' ? 'there' : this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
  }

  /**
   * Send an admin campaign email. Reports success like sendWeekendOffer, so a
   * recipient is only stamped as sent once the email is genuinely out.
   */
  async sendCampaign(to: string, vars: Omit<CampaignVars, 'appUrl' | 'supportEmail'>): Promise<boolean> {
    const { subject, html, text } = this.renderCampaign(vars);
    try {
      await this.dispatch({ to, subject, html, text, from: this.fromField() });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to send campaign email to ${to}: ${msg}`);
      return false;
    }
  }

  async sendRenewalSuccess(to: string, vars: Omit<RenewalSuccessVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = renewalSuccessTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      dashboardUrl: vars.dashboardUrl || `${this.config.appUrl}/dashboard`,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendPaymentFailed(to: string, vars: Omit<PaymentFailedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = paymentFailedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
      updatePaymentUrl: vars.updatePaymentUrl || `${this.config.appUrl}/subscription`,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendSubscriptionCancelled(to: string, vars: Omit<SubscriptionCancelledVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = subscriptionCancelledTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendSubscriptionEnded(to: string, vars: Omit<SubscriptionEndedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = subscriptionEndedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendCancellationFailed(to: string, vars: Omit<CancellationFailedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = cancellationFailedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendPostPublished(to: string, vars: Omit<PostPublishedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = postPublishedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendPostFailed(to: string, vars: Omit<PostFailedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = postFailedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendAutoReplyPaused(to: string, vars: Omit<AutoReplyPausedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = autoReplyPausedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendFeedbackConfirmation(to: string, vars: Omit<FeedbackConfirmationVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = feedbackConfirmationTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendContactConfirmation(to: string, vars: Omit<ContactConfirmationVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = contactConfirmationTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendAccountDeleted(to: string, vars: Omit<AccountDeletedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = accountDeletedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  async sendPlatformConnected(to: string, vars: Omit<PlatformConnectedVars, 'appUrl' | 'supportEmail'>): Promise<void> {
    const { subject, html, text } = platformConnectedTemplate({
      ...vars,
      userName: this.firstName(vars.userName),
      appUrl: this.config.appUrl,
      supportEmail: this.config.supportEmail,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  /** Password reset link (single use, 15 minutes). Sent even if marketing emails are off. */
  async sendPasswordReset(to: string, resetUrl: string): Promise<void> {
    const { subject, html, text } = passwordResetTemplate({ resetUrl, supportEmail: this.config.supportEmail });
    await this.sendSafe({ to, subject, html, text, from: this.fromField(), sensitive: true });
  }

  /** Admin team invitation with a single-use, 24-hour accept link. */
  async sendAdminInvitation(to: string, vars: Omit<AdminInvitationVars, 'supportEmail'>): Promise<void> {
    const { subject, html, text } = adminInvitationTemplate({ ...vars, supportEmail: this.config.supportEmail });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  /** Sent after auto-approval — includes the live referral link */
  async sendAffiliateApproved(to: string, refCode: string, channelUrl: string): Promise<void> {
    const { subject, html, text } = affiliateApplicationTemplate({
      email: to,
      channelUrl,
      refCode,
      appUrl: this.config.appUrl,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }

  /** Sent from the public marketing page form (no account yet) */
  async sendAffiliateApplicationReceived(to: string, channelUrl: string): Promise<void> {
    const { subject, html, text } = affiliateInquiryTemplate({
      email: to,
      channelUrl,
      appUrl: this.config.appUrl,
    });
    await this.sendSafe({ to, subject, html, text, from: this.fromField() });
  }
}
