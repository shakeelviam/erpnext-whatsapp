frappe.pages['whatsapp-dashboard'].on_page_load = function(wrapper) {
	var page = frappe.ui.make_app_page({
		parent: wrapper,
		title: 'WhatsApp Dashboard',
		single_column: true
	});

	page.main.html(frappe.render_template('whatsapp_dashboard'));

	// State
	let refreshInterval = null;
	let gatewayUrl = '';
	let apiKey = '';
	let dualMode = false;

	// Load settings then start polling
	frappe.call({
		method: 'whatsapp_integration.api.whatsapp_api.get_dashboard_data',
		callback: function(r) {
			if (r.message) {
				gatewayUrl = r.message.gateway_url || '';
				apiKey = r.message.gateway_api_key || '';
				dualMode = r.message.dual_number_mode || false;

				if (dualMode) {
					$('.inbound-section').show();
				} else {
					$('.inbound-section').hide();
				}

				refreshStatus();
				refreshInterval = setInterval(refreshStatus, 4000);
			} else {
				$('#wa-status-area').html(
					'<div class="alert alert-warning">WhatsApp Settings not configured. ' +
					'<a href="/app/whatsapp-settings">Configure now</a></div>'
				);
			}
		}
	});

	// Cleanup on page leave
	page.wrapper.on('page-change', function() {
		if (refreshInterval) clearInterval(refreshInterval);
	});

	function refreshStatus() {
		frappe.call({
			method: 'whatsapp_integration.api.whatsapp_api.get_gateway_health',
			callback: function(r) {
				if (!r.message || !r.message.success) {
					renderDisconnected(r.message ? r.message.error : 'Cannot reach gateway');
					return;
				}
				renderHealth(r.message.gateway);
			},
			error: function() {
				renderDisconnected('Failed to fetch gateway status');
			}
		});

		// Refresh QR codes
		refreshQR('outbound');
		if (dualMode) {
			refreshQR('inbound');
		}

		// Refresh recent logs
		refreshLogs();
	}

	function refreshQR(instance) {
		frappe.call({
			method: 'whatsapp_integration.api.whatsapp_api.get_qr_code',
			args: { instance: instance },
			callback: function(r) {
				let container = $('#qr-' + instance);
				if (!r.message || !r.message.success) {
					container.html('<div class="text-muted">Cannot fetch QR: ' +
						(r.message ? r.message.error : 'Error') + '</div>');
					return;
				}

				let data = r.message.data;
				if (data.connected) {
					container.html(
						'<div class="alert alert-success mb-0">' +
						'<i class="fa fa-check-circle"></i> Connected' +
						'</div>'
					);
				} else if (data.qr_code) {
					container.html(
						'<p class="text-muted small">Scan with WhatsApp &rarr; Linked Devices &rarr; Link a Device</p>' +
						'<img src="' + data.qr_code + '" style="max-width:250px;border:1px solid #ddd;border-radius:8px" />' +
						'<p class="text-muted small mt-2">Expires in ' + data.expires_in_seconds + 's</p>'
					);
				} else {
					container.html(
						'<div class="text-muted">' +
						'<i class="fa fa-spinner fa-spin"></i> ' +
						(data.message || 'Waiting for QR code...') +
						'</div>'
					);
				}
			},
			error: function() {
				$('#qr-' + instance).html('<div class="text-danger">Error fetching QR</div>');
			}
		});
	}

	function renderHealth(gw) {
		// Overall status badge
		let statusColor = { healthy: 'green', partial: 'orange', degraded: 'orange', disconnected: 'red' };
		let color = statusColor[gw.status] || 'grey';

		$('#wa-overall-status').html(
			'<span class="indicator-pill ' + color + '">' + (gw.status || 'unknown').toUpperCase() + '</span>'
		);

		// Outbound card
		renderInstanceCard('outbound', gw.outbound);

		// Inbound card
		if (gw.inbound) {
			renderInstanceCard('inbound', gw.inbound);
		}

		// Rate limit
		if (gw.rate_limit) {
			let rl = gw.rate_limit;
			$('#wa-rate-hourly').text(rl.hourly_sent + ' / ' + rl.hourly_limit);
			$('#wa-rate-daily').text(rl.daily_sent + ' / ' + rl.daily_limit);

			let hourlyPct = rl.hourly_limit ? Math.round((rl.hourly_sent / rl.hourly_limit) * 100) : 0;
			let dailyPct = rl.daily_limit ? Math.round((rl.daily_sent / rl.daily_limit) * 100) : 0;
			$('#wa-rate-hourly-bar').css('width', hourlyPct + '%')
				.removeClass('bg-success bg-warning bg-danger')
				.addClass(hourlyPct > 80 ? 'bg-danger' : (hourlyPct > 50 ? 'bg-warning' : 'bg-success'));
			$('#wa-rate-daily-bar').css('width', dailyPct + '%')
				.removeClass('bg-success bg-warning bg-danger')
				.addClass(dailyPct > 80 ? 'bg-danger' : (dailyPct > 50 ? 'bg-warning' : 'bg-success'));
		}

		// Queue
		if (gw.queue) {
			$('#wa-queue-pending').text(gw.queue.pending || 0);
			$('#wa-queue-total').text(gw.queue.total || 0);
		}

		// Uptime
		if (gw.uptime_seconds) {
			let hrs = Math.floor(gw.uptime_seconds / 3600);
			let mins = Math.floor((gw.uptime_seconds % 3600) / 60);
			$('#wa-uptime').text(hrs + 'h ' + mins + 'm');
		}
	}

	function renderInstanceCard(name, inst) {
		if (!inst) return;
		let statusMap = { connected: 'green', initializing: 'orange', disconnected: 'red' };
		let color = statusMap[inst.status] || 'grey';

		$('#status-' + name).html(
			'<span class="indicator-pill ' + color + '">' + (inst.status || 'unknown') + '</span>'
		);
		$('#sent-' + name).text(inst.messages_sent_today || 0);
		$('#recv-' + name).text(inst.messages_received_today || 0);
		$('#failures-' + name).text(inst.consecutive_failures || 0);
	}

	function renderDisconnected(error) {
		$('#wa-overall-status').html(
			'<span class="indicator-pill red">GATEWAY UNREACHABLE</span>'
		);
		$('#wa-status-area').find('.gateway-error').remove();
		$('#wa-status-area').prepend(
			'<div class="alert alert-danger gateway-error">' +
			'<i class="fa fa-exclamation-triangle"></i> ' + error +
			'<br><small>Make sure the WhatsApp Gateway service is running on the server.</small>' +
			'</div>'
		);
	}

	function refreshLogs() {
		frappe.call({
			method: 'whatsapp_integration.api.whatsapp_api.get_recent_logs',
			args: { limit: 10 },
			callback: function(r) {
				if (!r.message || !r.message.logs) return;

				let html = '';
				r.message.logs.forEach(function(log) {
					let statusColor = {
						sent: 'green', delivered: 'blue', failed: 'red', queued: 'orange'
					};
					let dirIcon = log.direction === 'Outgoing' ? 'fa-arrow-right text-primary' : 'fa-arrow-left text-success';
					let color = statusColor[log.status] || 'grey';

					html += '<tr>' +
						'<td><i class="fa ' + dirIcon + '"></i> ' + log.direction + '</td>' +
						'<td>' + (log.message_type || '-') + '</td>' +
						'<td>' + (log.related_order ?
							'<a href="/app/sales-order/' + log.related_order + '">' + log.related_order + '</a>' : '-') +
						'</td>' +
						'<td><span class="indicator-pill ' + color + '">' + (log.status || '-') + '</span></td>' +
						'<td>' + frappe.datetime.prettyDate(log.creation) + '</td>' +
						'</tr>';
				});

				if (!html) {
					html = '<tr><td colspan="5" class="text-muted text-center">No messages yet</td></tr>';
				}

				$('#wa-logs-body').html(html);
			}
		});
	}
};
