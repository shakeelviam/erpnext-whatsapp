app_name = "whatsapp_integration"
app_title = "WhatsApp Integration"
app_publisher = "Your Name"
app_description = "WhatsApp Integration for ERPNext - Two-Way Communication System"
app_email = "your@email.com"
app_license = "MIT"

# Document Events
doc_events = {
    "Sales Order": {
        "after_insert": "whatsapp_integration.notifications.sales_order_notification.on_sales_order_creation"
    }
}

# Fixtures
fixtures = []

# Website
website_route_rules = []
