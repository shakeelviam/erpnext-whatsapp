import frappe
from frappe.model.document import Document


class WhatsAppSettings(Document):
    def validate(self):
        if self.gateway_url:
            # Remove trailing slash
            self.gateway_url = self.gateway_url.rstrip("/")

        if self.business_owner_number:
            self.business_owner_number = self._clean_phone(self.business_owner_number)

        if self.customer_notification_number:
            self.customer_notification_number = self._clean_phone(self.customer_notification_number)

    @staticmethod
    def _clean_phone(number):
        """Clean phone number - keep only digits and leading +"""
        if not number:
            return number
        cleaned = "".join(c for c in number if c.isdigit() or c == "+")
        return cleaned

    @staticmethod
    def get_settings():
        """Get WhatsApp Settings as a dict"""
        try:
            settings = frappe.get_single("WhatsApp Settings")
            return settings
        except Exception:
            frappe.log_error("WhatsApp Settings not found. Please configure WhatsApp Integration.")
            return None
