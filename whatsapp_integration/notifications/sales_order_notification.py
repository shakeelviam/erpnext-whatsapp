import frappe
import json
from whatsapp_integration.notifications.message_formatter import (
    format_owner_notification,
    format_customer_confirmation,
    generate_content_hash,
    _get_customer_phone,
)


def on_sales_order_creation(doc, method):
    """
    Hook triggered after a Sales Order is inserted.
    Sends WhatsApp notifications to business owner and optionally to customer.
    Only triggers for orders with source = 'Website'.
    """
    # Only process website orders
    source = (doc.get("source") or "").strip()
    if source != "Website":
        frappe.logger("whatsapp").debug(
            f"Skipping non-website order {doc.name} (source: {source})"
        )
        return

    frappe.logger("whatsapp").info(
        f"Processing website order {doc.name} for WhatsApp notification"
    )

    # Get settings
    try:
        settings = frappe.get_single("WhatsApp Settings")
    except Exception as e:
        frappe.log_error(
            f"WhatsApp Settings not configured: {str(e)}",
            "WhatsApp Integration Error",
        )
        return

    gateway_url = (settings.gateway_url or "").rstrip("/")
    if not gateway_url:
        frappe.log_error(
            "WhatsApp Gateway URL not configured",
            "WhatsApp Integration Error",
        )
        return

    # Send owner notification
    if settings.enable_owner_notifications and settings.business_owner_number:
        frappe.enqueue(
            _send_owner_notification,
            queue="short",
            timeout=60,
            doc=doc,
            settings=settings,
            gateway_url=gateway_url,
        )

    # Send customer notification
    if settings.enable_customer_notifications:
        customer_phone = _get_customer_phone(doc)
        if customer_phone:
            frappe.enqueue(
                _send_customer_notification,
                queue="short",
                timeout=60,
                doc=doc,
                settings=settings,
                gateway_url=gateway_url,
                customer_phone=customer_phone,
            )
        else:
            frappe.logger("whatsapp").info(
                f"No phone number found for customer in order {doc.name}, skipping customer notification"
            )


def _send_owner_notification(doc, settings, gateway_url):
    """Send WhatsApp notification to business owner (runs in background)."""
    try:
        message = format_owner_notification(doc)
        result = _send_to_gateway(
            gateway_url=gateway_url,
            api_key=settings.get_password("gateway_api_key") if settings.gateway_api_key else None,
            to=settings.business_owner_number,
            message=message,
            metadata={
                "order_id": doc.name,
                "type": "owner_notification",
            },
        )

        # Log the message
        _log_message(
            message_id=result.get("message_id"),
            direction="Outgoing",
            message_type="owner_notification",
            recipient_number=settings.business_owner_number,
            related_order=doc.name,
            message_content_hash=generate_content_hash(message),
            status="sent" if result.get("success") else ("queued" if result.get("queued") else "failed"),
            error_message=result.get("message") if not result.get("success") else None,
        )

        if not result.get("success") and not result.get("queued"):
            _handle_failure(doc, settings, message, "owner_notification", result)

    except Exception as e:
        frappe.log_error(
            f"Failed to send owner notification for {doc.name}: {str(e)}",
            "WhatsApp Owner Notification Error",
        )
        _handle_failure(doc, settings, None, "owner_notification", {"error": str(e)})


def _send_customer_notification(doc, settings, gateway_url, customer_phone):
    """Send WhatsApp order confirmation to customer (runs in background)."""
    try:
        message = format_customer_confirmation(doc, settings)
        result = _send_to_gateway(
            gateway_url=gateway_url,
            api_key=settings.get_password("gateway_api_key") if settings.gateway_api_key else None,
            to=customer_phone,
            message=message,
            metadata={
                "order_id": doc.name,
                "type": "order_confirmation",
            },
        )

        # Log the message
        _log_message(
            message_id=result.get("message_id"),
            direction="Outgoing",
            message_type="order_confirmation",
            recipient_number=customer_phone,
            related_order=doc.name,
            message_content_hash=generate_content_hash(message),
            status="sent" if result.get("success") else ("queued" if result.get("queued") else "failed"),
            error_message=result.get("message") if not result.get("success") else None,
        )

        if not result.get("success") and not result.get("queued"):
            _handle_failure(doc, settings, message, "order_confirmation", result)

    except Exception as e:
        frappe.log_error(
            f"Failed to send customer notification for {doc.name}: {str(e)}",
            "WhatsApp Customer Notification Error",
        )


def _send_to_gateway(gateway_url, api_key, to, message, metadata=None):
    """Send a message to the WhatsApp Gateway API."""
    import requests

    url = f"{gateway_url}/send-message"
    headers = {"Content-Type": "application/json"}

    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    payload = {
        "to": to,
        "message": message,
        "metadata": metadata or {},
    }

    try:
        response = requests.post(url, json=payload, headers=headers, timeout=30)
        result = response.json()
        return result
    except requests.exceptions.ConnectionError:
        frappe.logger("whatsapp").error(
            f"Cannot connect to WhatsApp Gateway at {gateway_url}"
        )
        return {
            "success": False,
            "error": "gateway_unreachable",
            "message": f"Cannot connect to WhatsApp Gateway at {gateway_url}",
        }
    except requests.exceptions.Timeout:
        frappe.logger("whatsapp").error("WhatsApp Gateway request timed out")
        return {
            "success": False,
            "error": "gateway_timeout",
            "message": "WhatsApp Gateway request timed out after 30 seconds",
        }
    except Exception as e:
        frappe.logger("whatsapp").error(f"Gateway request error: {str(e)}")
        return {
            "success": False,
            "error": "gateway_error",
            "message": str(e),
        }


def _log_message(
    message_id=None,
    direction="Outgoing",
    message_type=None,
    recipient_number=None,
    sender_number=None,
    related_order=None,
    message_content_hash=None,
    status="sent",
    error_message=None,
    retry_count=0,
):
    """Create a WhatsApp Message Log entry."""
    try:
        log = frappe.get_doc(
            {
                "doctype": "WhatsApp Message Log",
                "message_id": message_id or f"local_{frappe.generate_hash(length=10)}",
                "direction": direction,
                "message_type": message_type,
                "recipient_number": recipient_number,
                "sender_number": sender_number,
                "related_order": related_order,
                "message_content_hash": message_content_hash,
                "status": status,
                "error_message": error_message,
                "retry_count": retry_count,
                "sent_timestamp": frappe.utils.now_datetime() if status == "sent" else None,
            }
        )
        log.insert(ignore_permissions=True)
        frappe.db.commit()
    except Exception as e:
        frappe.log_error(
            f"Failed to create WhatsApp Message Log: {str(e)}",
            "WhatsApp Log Error",
        )


def _handle_failure(doc, settings, message, notification_type, result):
    """Handle notification failure - send fallback email if enabled."""
    if not settings.enable_fallback_email:
        return

    recipient = settings.fallback_email_recipient
    if not recipient:
        return

    try:
        subject = f"WhatsApp Notification Failed - {doc.name}"
        email_message = (
            f"<p>WhatsApp notification failed for Sales Order <b>{doc.name}</b>.</p>"
            f"<p><b>Type:</b> {notification_type}</p>"
            f"<p><b>Error:</b> {result.get('error', 'Unknown')}</p>"
            f"<p><b>Details:</b> {result.get('message', 'No details available')}</p>"
        )

        if message:
            email_message += (
                f"<hr><p><b>Original message content:</b></p>"
                f"<pre>{frappe.utils.escape_html(message)}</pre>"
            )

        frappe.sendmail(
            recipients=[recipient],
            subject=subject,
            message=email_message,
            now=True,
        )

        frappe.logger("whatsapp").info(
            f"Fallback email sent for {doc.name} to {recipient}"
        )
    except Exception as e:
        frappe.log_error(
            f"Failed to send fallback email for {doc.name}: {str(e)}",
            "WhatsApp Fallback Email Error",
        )
