import frappe
import json
from whatsapp_integration.notifications.message_formatter import (
    format_track_response,
    format_help_response,
    format_cancel_response,
    format_forwarded_message,
    generate_content_hash,
)


@frappe.whitelist(allow_guest=True)
def receive_message():
    """
    Webhook endpoint to receive incoming WhatsApp messages from the gateway.
    Called by the WhatsApp Gateway when a customer sends a message.

    Expected POST body:
    {
        "from": "+1234567890",
        "message": "TRACK",
        "timestamp": "2026-02-12T14:30:00Z",
        "message_id": "3EB0C9A5B2F9E4D6"
    }
    """
    try:
        # Parse request data
        if frappe.request.data:
            data = json.loads(frappe.request.data)
        else:
            data = frappe.form_dict

        sender = data.get("from", "").strip()
        message_body = data.get("message", "").strip()
        timestamp = data.get("timestamp", "")
        message_id = data.get("message_id", "")

        if not sender or not message_body:
            frappe.response["http_status_code"] = 400
            return {"success": False, "error": "Missing 'from' or 'message' field"}

        frappe.logger("whatsapp").info(
            f"Incoming message from {sender}: {message_body[:50]}"
        )

        # Log incoming message
        _log_incoming_message(
            message_id=message_id,
            sender_number=sender,
            message_body=message_body,
        )

        # Get settings
        try:
            settings = frappe.get_single("WhatsApp Settings")
        except Exception:
            frappe.logger("whatsapp").error("WhatsApp Settings not configured")
            return {"success": True, "processed": False, "reason": "settings_not_configured"}

        if not settings.enable_two_way_communication:
            frappe.logger("whatsapp").debug("Two-way communication disabled")
            return {"success": True, "processed": False, "reason": "two_way_disabled"}

        # Parse command
        command = message_body.upper().strip()
        response_message = None
        processed = False

        if command == "TRACK":
            response_message = _handle_track_command(sender, settings)
            processed = True
        elif command == "CANCEL":
            response_message = _handle_cancel_command(sender, settings)
            processed = True
        elif command == "HELP":
            response_message = format_help_response(settings)
            processed = True

        # If a command was recognized, send response back to customer
        if response_message:
            _send_response_to_customer(sender, response_message, settings)

        # Forward all messages (including commands) to business owner
        _forward_to_owner(sender, message_body, settings)

        return {"success": True, "processed": processed}

    except Exception as e:
        frappe.log_error(
            f"Error processing incoming WhatsApp message: {str(e)}",
            "WhatsApp Webhook Error",
        )
        return {"success": False, "error": str(e)}


def _handle_track_command(sender_number, settings):
    """Handle the TRACK command - find the customer's latest order and return status."""
    try:
        # Find the customer linked to this phone number
        order = _find_latest_order_by_phone(sender_number)

        if not order:
            return (
                "📦 No recent orders found for your number.\n\n"
                "If you placed an order recently, please contact support.\n"
                "Reply HELP for contact details."
            )

        sales_order = frappe.get_doc("Sales Order", order)
        return format_track_response(sales_order)

    except Exception as e:
        frappe.log_error(
            f"Error handling TRACK command from {sender_number}: {str(e)}",
            "WhatsApp TRACK Error",
        )
        return (
            "⚠️ Sorry, we couldn't retrieve your order status right now.\n"
            "Please try again later or reply HELP for support."
        )


def _handle_cancel_command(sender_number, settings):
    """Handle the CANCEL command - attempt to cancel the customer's latest order."""
    if not settings.auto_cancel_enabled:
        return (
            "⚠️ Order cancellation via WhatsApp is not available.\n"
            "Please contact support to cancel your order.\n"
            "Reply HELP for contact details."
        )

    try:
        order_name = _find_latest_order_by_phone(sender_number)

        if not order_name:
            return (
                "📦 No recent orders found for your number.\n\n"
                "Reply HELP for support."
            )

        sales_order = frappe.get_doc("Sales Order", order_name)

        # Check if order can be cancelled
        if sales_order.docstatus != 1:
            return format_cancel_response(
                sales_order, False, "Order is not in a cancellable state (not submitted)"
            )

        if sales_order.delivery_status in ("Fully Delivered", "Partly Delivered"):
            return format_cancel_response(
                sales_order, False, "Order has already been shipped/delivered"
            )

        if sales_order.status in ("Cancelled", "Closed"):
            return format_cancel_response(
                sales_order, False, f"Order is already {sales_order.status.lower()}"
            )

        # Cancel the order
        sales_order.cancel()
        frappe.db.commit()

        frappe.logger("whatsapp").info(
            f"Order {order_name} cancelled via WhatsApp by {sender_number}"
        )

        return format_cancel_response(sales_order, True)

    except Exception as e:
        frappe.log_error(
            f"Error handling CANCEL command from {sender_number}: {str(e)}",
            "WhatsApp CANCEL Error",
        )
        return (
            "⚠️ Sorry, we couldn't process your cancellation right now.\n"
            "Please contact support for assistance.\n"
            "Reply HELP for contact details."
        )


def _find_latest_order_by_phone(phone_number):
    """
    Find the most recent Sales Order for a customer identified by phone number.
    Searches contact_phone on Sales Order, then Contact mobile_no/phone.
    """
    # Clean the phone number for matching
    cleaned = phone_number.replace("+", "").replace(" ", "").replace("-", "")

    # Try direct match on Sales Order contact_phone
    orders = frappe.get_all(
        "Sales Order",
        filters={
            "contact_phone": ["like", f"%{cleaned[-10:]}%"],
            "docstatus": ["<", 2],
        },
        fields=["name"],
        order_by="creation desc",
        limit=1,
    )

    if orders:
        return orders[0].name

    # Try finding via Contact -> Customer -> Sales Order
    contacts = frappe.get_all(
        "Contact",
        or_filters={
            "mobile_no": ["like", f"%{cleaned[-10:]}%"],
            "phone": ["like", f"%{cleaned[-10:]}%"],
        },
        fields=["name"],
        limit=5,
    )

    for contact in contacts:
        # Get linked customer
        links = frappe.get_all(
            "Dynamic Link",
            filters={
                "parent": contact.name,
                "parenttype": "Contact",
                "link_doctype": "Customer",
            },
            fields=["link_name"],
            limit=1,
        )

        if links:
            customer = links[0].link_name
            orders = frappe.get_all(
                "Sales Order",
                filters={
                    "customer": customer,
                    "docstatus": ["<", 2],
                },
                fields=["name"],
                order_by="creation desc",
                limit=1,
            )
            if orders:
                return orders[0].name

    return None


def _send_response_to_customer(to_number, message, settings):
    """Send a response message back to the customer via the gateway."""
    import requests

    gateway_url = (settings.gateway_url or "").rstrip("/")
    if not gateway_url:
        frappe.logger("whatsapp").error("Gateway URL not configured, cannot send response")
        return

    api_key = None
    if settings.gateway_api_key:
        try:
            api_key = settings.get_password("gateway_api_key")
        except Exception:
            pass

    url = f"{gateway_url}/send-message"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    payload = {
        "to": to_number,
        "message": message,
        "metadata": {"type": "command_response"},
    }

    try:
        response = requests.post(url, json=payload, headers=headers, timeout=30)
        result = response.json()

        # Log the response
        _log_outgoing_message(
            message_id=result.get("message_id"),
            recipient_number=to_number,
            message_type="command_response",
            message_content_hash=generate_content_hash(message),
            status="sent" if result.get("success") else "failed",
            error_message=result.get("message") if not result.get("success") else None,
        )

    except Exception as e:
        frappe.log_error(
            f"Failed to send response to {to_number}: {str(e)}",
            "WhatsApp Response Error",
        )


def _forward_to_owner(sender_number, message_body, settings):
    """Forward a customer message to the business owner."""
    import requests

    if not settings.business_owner_number:
        return

    gateway_url = (settings.gateway_url or "").rstrip("/")
    if not gateway_url:
        return

    api_key = None
    if settings.gateway_api_key:
        try:
            api_key = settings.get_password("gateway_api_key")
        except Exception:
            pass

    # Try to find customer name and related order
    customer_name = _find_customer_name_by_phone(sender_number)
    related_order = _find_latest_order_by_phone(sender_number)

    forwarded = format_forwarded_message(
        sender_number=sender_number,
        message_body=message_body,
        customer_name=customer_name,
        related_order=related_order,
    )

    url = f"{gateway_url}/send-message"
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    payload = {
        "to": settings.business_owner_number,
        "message": forwarded,
        "metadata": {
            "type": "forwarded_message",
            "original_sender": sender_number,
            "related_order": related_order,
        },
    }

    try:
        response = requests.post(url, json=payload, headers=headers, timeout=30)
        result = response.json()

        _log_outgoing_message(
            message_id=result.get("message_id"),
            recipient_number=settings.business_owner_number,
            message_type="forwarded_message",
            related_order=related_order,
            message_content_hash=generate_content_hash(forwarded),
            status="sent" if result.get("success") else "failed",
            error_message=result.get("message") if not result.get("success") else None,
        )

    except Exception as e:
        frappe.log_error(
            f"Failed to forward message to owner: {str(e)}",
            "WhatsApp Forward Error",
        )


def _find_customer_name_by_phone(phone_number):
    """Find customer name by phone number."""
    cleaned = phone_number.replace("+", "").replace(" ", "").replace("-", "")

    contacts = frappe.get_all(
        "Contact",
        or_filters={
            "mobile_no": ["like", f"%{cleaned[-10:]}%"],
            "phone": ["like", f"%{cleaned[-10:]}%"],
        },
        fields=["first_name", "last_name"],
        limit=1,
    )

    if contacts:
        first = contacts[0].get("first_name") or ""
        last = contacts[0].get("last_name") or ""
        return f"{first} {last}".strip() or None

    return None


def _log_incoming_message(message_id, sender_number, message_body):
    """Log an incoming WhatsApp message."""
    try:
        related_order = _find_latest_order_by_phone(sender_number)

        log = frappe.get_doc(
            {
                "doctype": "WhatsApp Message Log",
                "message_id": message_id or f"in_{frappe.generate_hash(length=10)}",
                "direction": "Incoming",
                "message_type": "customer_reply",
                "sender_number": sender_number,
                "related_order": related_order,
                "message_content_hash": generate_content_hash(message_body),
                "status": "delivered",
                "sent_timestamp": frappe.utils.now_datetime(),
            }
        )
        log.insert(ignore_permissions=True)
        frappe.db.commit()
    except Exception as e:
        frappe.log_error(
            f"Failed to log incoming message: {str(e)}",
            "WhatsApp Log Error",
        )


def _log_outgoing_message(
    message_id=None,
    recipient_number=None,
    message_type=None,
    related_order=None,
    message_content_hash=None,
    status="sent",
    error_message=None,
):
    """Log an outgoing WhatsApp message."""
    try:
        log = frappe.get_doc(
            {
                "doctype": "WhatsApp Message Log",
                "message_id": message_id or f"out_{frappe.generate_hash(length=10)}",
                "direction": "Outgoing",
                "message_type": message_type,
                "recipient_number": recipient_number,
                "related_order": related_order,
                "message_content_hash": message_content_hash,
                "status": status,
                "error_message": error_message,
                "sent_timestamp": frappe.utils.now_datetime() if status == "sent" else None,
            }
        )
        log.insert(ignore_permissions=True)
        frappe.db.commit()
    except Exception as e:
        frappe.log_error(
            f"Failed to log outgoing message: {str(e)}",
            "WhatsApp Log Error",
        )


@frappe.whitelist()
def get_gateway_health():
    """
    API endpoint to check WhatsApp Gateway health from ERPNext.
    Accessible at: /api/method/whatsapp_integration.api.whatsapp_api.get_gateway_health
    """
    import requests

    try:
        settings = frappe.get_single("WhatsApp Settings")
    except Exception:
        return {"success": False, "error": "WhatsApp Settings not configured"}

    gateway_url = (settings.gateway_url or "").rstrip("/")
    if not gateway_url:
        return {"success": False, "error": "Gateway URL not configured"}

    api_key = None
    if settings.gateway_api_key:
        try:
            api_key = settings.get_password("gateway_api_key")
        except Exception:
            pass

    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    try:
        response = requests.get(f"{gateway_url}/health", headers=headers, timeout=10)
        return {"success": True, "gateway": response.json()}
    except requests.exceptions.ConnectionError:
        return {"success": False, "error": f"Cannot connect to gateway at {gateway_url}"}
    except Exception as e:
        return {"success": False, "error": str(e)}


@frappe.whitelist()
def export_message_logs():
    """
    Export WhatsApp Message Logs as CSV.
    Accessible at: /api/method/whatsapp_integration.api.whatsapp_api.export_message_logs
    """
    frappe.only_for("System Manager")

    logs = frappe.get_all(
        "WhatsApp Message Log",
        fields=[
            "name",
            "message_id",
            "direction",
            "message_type",
            "recipient_number",
            "sender_number",
            "related_order",
            "status",
            "error_message",
            "retry_count",
            "sent_timestamp",
            "delivered_timestamp",
            "creation",
        ],
        order_by="creation desc",
        limit=10000,
    )

    return {"success": True, "count": len(logs), "logs": logs}


@frappe.whitelist()
def get_dashboard_data():
    """
    Return settings needed by the WhatsApp Dashboard page.
    Called once on page load to configure the JS polling.
    """
    frappe.only_for("System Manager")

    try:
        settings = frappe.get_single("WhatsApp Settings")
        return {
            "gateway_url": settings.gateway_url,
            "gateway_api_key": settings.get_password("gateway_api_key") if settings.gateway_api_key else "",
            "dual_number_mode": bool(settings.dual_number_mode) if hasattr(settings, "dual_number_mode") else False,
            "business_owner_number": settings.business_owner_number,
            "enable_owner_notifications": settings.enable_owner_notifications,
            "enable_customer_notifications": settings.enable_customer_notifications,
        }
    except Exception:
        return None


@frappe.whitelist()
def get_qr_code(instance="outbound"):
    """
    Proxy QR code request from ERPNext UI to the gateway.
    This way the client's browser never needs direct access to the gateway port.
    """
    frappe.only_for("System Manager")
    import requests

    try:
        settings = frappe.get_single("WhatsApp Settings")
    except Exception:
        return {"success": False, "error": "WhatsApp Settings not configured"}

    gateway_url = (settings.gateway_url or "").rstrip("/")
    if not gateway_url:
        return {"success": False, "error": "Gateway URL not configured"}

    api_key = None
    if settings.gateway_api_key:
        try:
            api_key = settings.get_password("gateway_api_key")
        except Exception:
            pass

    headers = {}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    try:
        response = requests.get(
            f"{gateway_url}/qr/{instance}",
            headers=headers,
            timeout=10,
        )
        return {"success": True, "data": response.json()}
    except requests.exceptions.ConnectionError:
        return {"success": False, "error": f"Cannot connect to gateway at {gateway_url}"}
    except Exception as e:
        return {"success": False, "error": str(e)}


@frappe.whitelist()
def get_recent_logs(limit=10):
    """
    Get recent WhatsApp Message Logs for the dashboard.
    """
    frappe.only_for("System Manager")

    limit = min(int(limit), 50)

    logs = frappe.get_all(
        "WhatsApp Message Log",
        fields=[
            "name",
            "direction",
            "message_type",
            "related_order",
            "status",
            "error_message",
            "creation",
        ],
        order_by="creation desc",
        limit=limit,
    )

    return {"success": True, "logs": logs}
