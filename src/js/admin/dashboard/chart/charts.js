/* ============================================
   QUARTO - Chart Initialization & Logic
   ============================================ */

let revenueChart, occupancyChart, paymentChart;

function getChartOptions(suffix) {
    return {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
            legend: { display: false },
            tooltip: {
                backgroundColor: 'rgba(0, 0, 0, 0.8)',
                padding: 12,
                titleFont: { size: 14, weight: 'bold' },
                bodyFont: { size: 13 },
                callbacks: {
                    label: function (context) {
                        return suffix + context.parsed.y.toLocaleString();
                    }
                }
            }
        },
        scales: {
            y: {
                beginAtZero: true,
                grid: { color: 'rgba(0, 0, 0, 0.05)' },
                ticks: {
                    callback: function (value) {
                        return suffix + value.toLocaleString();
                    }
                }
            },
            x: { grid: { display: false } }
        },
        interaction: { intersect: false, mode: 'index' }
    };
}

function initCharts() {
    // Revenue Chart
    const revenueCtx = document.getElementById('revenueChart').getContext('2d');
    revenueChart = new Chart(revenueCtx, {
        type: 'line',
        data: {
            labels: chartData.revenue.week.labels,
            datasets: [{
                label: 'Revenue',
                data: chartData.revenue.week.data,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16, 185, 129, 0.1)',
                borderWidth: 3,
                tension: 0.4,
                fill: true,
                pointRadius: 6,
                pointHoverRadius: 8,
                pointBackgroundColor: '#10b981',
                pointBorderColor: '#fff',
                pointBorderWidth: 2,
                pointHoverBackgroundColor: '#059669',
                pointHoverBorderColor: '#fff'
            }]
        },
        options: getChartOptions('₱')
    });

    // Occupancy Chart
    const occupancyCtx = document.getElementById('occupancyChart').getContext('2d');
    occupancyChart = new Chart(occupancyCtx, {
        type: 'line',
        data: {
            labels: chartData.occupancy.week.labels,
            datasets: [{
                label: 'Occupancy Rate',
                data: chartData.occupancy.week.data,
                borderColor: '#3b82f6',
                backgroundColor: 'rgba(59, 130, 246, 0.1)',
                borderWidth: 3,
                tension: 0.4,
                fill: true,
                pointRadius: 6,
                pointHoverRadius: 8,
                pointBackgroundColor: '#3b82f6',
                pointBorderColor: '#fff',
                pointBorderWidth: 2,
                pointHoverBackgroundColor: '#2563eb',
                pointHoverBorderColor: '#fff'
            }]
        },
        options: getChartOptions('%')
    });

    // Payment Chart
    const paymentCtx = document.getElementById('paymentChart').getContext('2d');
    paymentChart = new Chart(paymentCtx, {
        type: 'line',
        data: {
            labels: chartData.payment.week.labels,
            datasets: [{
                label: 'Payments',
                data: chartData.payment.week.data,
                borderColor: '#ef4444',
                backgroundColor: 'rgba(239, 68, 68, 0.1)',
                borderWidth: 3,
                tension: 0.4,
                fill: true,
                pointRadius: 6,
                pointHoverRadius: 8,
                pointBackgroundColor: '#ef4444',
                pointBorderColor: '#fff',
                pointBorderWidth: 2,
                pointHoverBackgroundColor: '#dc2626',
                pointHoverBorderColor: '#fff'
            }]
        },
        options: getChartOptions('')
    });
}

function updateChart(chartType, period) {
    const buttons = event.target.parentElement.querySelectorAll('.chart-btn');
    buttons.forEach(btn => btn.classList.remove('active'));
    event.target.classList.add('active');

    let chart, data, suffix;
    if (chartType === 'revenue') {
        chart = revenueChart;
        data = chartData.revenue[period];
        suffix = '₱';
    } else if (chartType === 'occupancy') {
        chart = occupancyChart;
        data = chartData.occupancy[period];
        suffix = '%';
    } else {
        chart = paymentChart;
        data = chartData.payment[period];
        suffix = '';
    }

    chart.data.labels = data.labels;
    chart.data.datasets[0].data = data.data;
    chart.options = getChartOptions(suffix);
    chart.update('active');
}

window.addEventListener('load', initCharts);
