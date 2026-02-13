import frappe
from datetime import datetime, timedelta
import hashlib


def format_owner_notification(sales_order):
    """Format the business owner notification message for a new sales order."""
    items = sales_order.get("items", [])
    item_count = len(items)
    total_amount = sales_order.get("grand_total") or sales_order.get("rounded_total") or 0
    currency = sales_order.get("currency", "AED")

    # Get customer contact info
    customer_name = sales_order.get("customer_name", "Unknown")
    customer_phone = _get_customer_phone(sales_order)
    customer_email = _get_customer_email(sales_order)

    # Build ERPNext link
    erp_url = frappe.utils.get_url()
    order_link = f"{erp_url}/app/sales-order/{sales_order.name}"

    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    message = (
        f"🛒 NEW WEBSITE ORDER\n"
        f"\n"
        f"Order: {sales_order.name}\n"
        f"Customer: {customer_name}\n"
        f"Items: {item_count} product{'s' if item_count != 1 else ''}\n"
        f"Total: {currency} {total_amount:,.2f}\n"
        f"\n"
    )

    if customer_phone:
        message += f"📱 {customer_phone}\n"
    if customer_email:
        message += f"📧 {customer_email}\n"

    message += (
        f"\n"
        f"View Order: {order_link}\n"
        f"\n"
        f"⏰ {timestamp}"
    )

    return message


def format_customer_confirmation(sales_order, settings):
    """Format the customer order confirmation message."""
    items = sales_order.get("items", [])
    total_amount = sales_order.get("grand_total") or sales_order.get("rounded_total") or 0
    currency = sales_order.get("currency", "AED")

    customer_name = sales_order.get("customer_name", "Customer")
    # Use first name only
    first_name = customer_name.split(" ")[0] if customer_name else "Customer"

    # Build item summary (max 5 items shown)
    item_lines = []
    for i, item in enumerate(items[:5]):
        qty = int(item.get("qty", 1))
        item_name = item.get("item_name", item.get("item_code", "Item"))
        item_lines.append(f"  • {qty}x {item_name}")
    if len(items) > 5:
        item_lines.append(f"  ... and {len(items) - 5} more items")
    item_summary = "\n".join(item_lines)

    # Delivery estimate
    delivery_days = settings.get("delivery_estimate_days") or 3
    delivery_date = (datetime.now() + timedelta(days=delivery_days)).strftime("%B %d, %Y")

    business_name = settings.get("business_name") or "Our Store"

    message = (
        f"✅ Order Confirmed!\n"
        f"\n"
        f"Hi {first_name},\n"
        f"\n"
        f"Your order {sales_order.name} has been confirmed.\n"
        f"\n"
        f"📦 Items:\n"
        f"{item_summary}\n"
        f"💰 Total: {currency} {total_amount:,.2f}\n"
        f"🚚 Expected Delivery: {delivery_date}\n"
        f"\n"
        f"━━━━━━━━━━━━━━━━\n"
        f"Quick Commands:\n"
        f"• Reply TRACK - Check status\n"
        f"• Reply HELP - Contact support\n"
        f"\n"
        f"Thank you for your order!\n"
        f"{business_name}"
    )

    return message


def format_track_response(sales_order):
    """Format the TRACK command response."""
    status = sales_order.get("status", "Unknown")
    delivery_status = sales_order.get("delivery_status", "Not Packed")
    total_amount = sales_order.get("grand_total") or 0
    currency = sales_order.get("currency", "AED")

    # Check for delivery note / tracking
    tracking_info = ""
    delivery_notes = frappe.get_all(
        "Delivery Note Item",
        filters={"against_sales_order": sales_order.name, "docstatus": 1},
        fields=["parent"],
        limit=1,
    )
    if delivery_notes:
        dn = frappe.get_doc("Delivery Note", delivery_notes[0].parent)
        tracking_info = f"\n📋 Delivery Note: {dn.name}"
        if hasattr(dn, "tracking_number") and dn.tracking_number:
            tracking_info += f"\n🔍 Tracking: {dn.tracking_number}"

    message = (
        f"📦 Order Status: {sales_order.name}\n"
        f"\n"
        f"Status: {status}\n"
        f"Delivery: {delivery_status}\n"
        f"Total: {currency} {total_amount:,.2f}"
        f"{tracking_info}\n"
        f"\n"
        f"Reply HELP for support."
    )

    return message


def format_help_response(settings):
    """Format the HELP command response."""
    business_name = settings.get("business_name") or "Our Store"
    support_contact = settings.get("support_contact") or "our support team"
    business_hours = settings.get("business_hours") or "Sun-Thu 9AM-6PM"

    message = (
        f"ℹ️ {business_name} - Help\n"
        f"\n"
        f"Available Commands:\n"
        f"• TRACK - Check your order status\n"
        f"• HELP - Show this help message\n"
        f"\n"
        f"📞 Contact: {support_contact}\n"
        f"🕐 Business Hours: {business_hours}\n"
        f"\n"
        f"For other inquiries, simply type your message and we'll get back to you."
    )

    if settings.get("auto_cancel_enabled"):
        message = message.replace(
            "• HELP - Show this help message",
            "• CANCEL - Cancel your last order\n• HELP - Show this help message"
        )

    return message


def format_cancel_response(sales_order, success, reason=""):
    """Format the CANCEL command response."""
    if success:
        return (
            f"❌ Order Cancelled\n"
            f"\n"
            f"Your order {sales_order.name} has been cancelled.\n"
            f"If you were charged, a refund will be processed.\n"
            f"\n"
            f"Reply HELP for support."
        )
    else:
        return (
            f"⚠️ Cannot Cancel Order\n"
            f"\n"
            f"Order {sales_order.name} cannot be cancelled.\n"
            f"Reason: {reason}\n"
            f"\n"
            f"Please contact support for assistance.\n"
            f"Reply HELP for contact details."
        )


def format_forwarded_message(sender_number, message_body, customer_name=None, related_order=None):
    """Format a forwarded customer message for the business owner."""
    name_str = customer_name or sender_number
    parts = [f"[Customer: {name_str}]"]

    if related_order:
        parts.append(f"[Order: {related_order}]")

    parts.append(f"\n{message_body}")

    return " ".join(parts)


def generate_content_hash(message):
    """Generate SHA256 hash of message content."""
    return hashlib.sha256(message.encode("utf-8")).hexdigest()


def _get_customer_phone(sales_order):
    """Extract customer phone number from sales order or customer record."""
    # Try contact_phone on the order first
    phone = sales_order.get("contact_phone")
    if phone:
        return phone

    # Try the customer's primary contact
    customer = sales_order.get("customer")
    if customer:
        try:
            contact = frappe.db.get_value(
                "Dynamic Link",
                {"link_doctype": "Customer", "link_name": customer, "parenttype": "Contact"},
                "parent",
            )
            if contact:
                phone = frappe.db.get_value("Contact", contact, "mobile_no") or frappe.db.get_value(
                    "Contact", contact, "phone"
                )
                if phone:
                    return phone
        except Exception:
            pass

    # Try customer record directly
    try:
        phone = frappe.db.get_value("Customer", customer, "mobile_no")
        if phone:
            return phone
    except Exception:
        pass

    return None


def _get_customer_email(sales_order):
    """Extract customer email from sales order."""
    return sales_order.get("contact_email") or None
