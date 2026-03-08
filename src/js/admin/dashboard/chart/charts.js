/* ============================================
   QUARTO - Chart Initialization & Logic
   ============================================ */

let revenueChart, occupancyChart, paymentChart;

function getChartOptions(suffix = '', isPercent = false) {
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
                        let label = context.dataset.label || '';
                        if (label) {
                            label += ': ';
                        }
                        let value = context.parsed.y;
                        if (value !== null) {
                             if(isPercent) {
                                label += value.toFixed(1) + suffix;
                             } else {
                                label += suffix + value.toLocaleString();
                             }
                        }
                        return label;
                    }
                }
            }
        },
        scales: {
            y: {
                beginAtZero: true,
                max: isPercent ? 100 : undefined,
                grid: { color: 'rgba(0, 0, 0, 0.05)' },
                ticks: {
                    callback: function (value) {
                         if(isPercent) return value + suffix;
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
    const revenueCtx = document.getElementById('revenueChart').getContext('2d');
    const initialRevenueData = getChartData('revenue', 'week');
    revenueChart = new Chart(revenueCtx, {
        type: 'line',
        data: {
            labels: initialRevenueData.labels,
            datasets: [{
                label: 'Revenue',
                data: initialRevenueData.data,
                borderColor: '#10b981',
                backgroundColor: 'rgba(16, 185, 129, 0.1)',
                borderWidth: 3, tension: 0.4, fill: true,
                pointRadius: 6, pointHoverRadius: 8, pointBackgroundColor: '#10b981',
                pointBorderColor: '#fff', pointBorderWidth: 2, pointHoverBackgroundColor: '#059669',
                pointHoverBorderColor: '#fff'
            }]
        },
        options: getChartOptions('₱')
    });

    const occupancyCtx = document.getElementById('occupancyChart').getContext('2d');
    const initialOccupancyData = getChartData('occupancy', 'week');
    occupancyChart = new Chart(occupancyCtx, {
        type: 'line',
        data: {
            labels: initialOccupancyData.labels,
            datasets: [{
                label: 'Occupancy Rate',
                data: initialOccupancyData.data,
                borderColor: '#3b82f6',
                backgroundColor: 'rgba(59, 130, 246, 0.1)',
                borderWidth: 3,
                tension: 0.4,
                fill: !initialOccupancyData.allZero,
                pointRadius: 6,
                pointHoverRadius: 8,
                pointBackgroundColor: '#3b82f6',
                pointBorderColor: '#fff',
                pointBorderWidth: 2,
                pointHoverBackgroundColor: '#2563eb',
                pointHoverBorderColor: '#fff'
            }]
        },
        options: getChartOptions('%', true)
    });

    const paymentCtx = document.getElementById('paymentChart').getContext('2d');
    const initialPaymentData = getChartData('payment', 'week');
    paymentChart = new Chart(paymentCtx, {
        type: 'line',
        data: {
            labels: initialPaymentData.labels,
            datasets: [{
                label: 'Payments Made',
                data: initialPaymentData.data,
                borderColor: '#ef4444',
                backgroundColor: 'rgba(239, 68, 68, 0.1)',
                borderWidth: 3, tension: 0.4, fill: true,
                pointRadius: 6, pointHoverRadius: 8, pointBackgroundColor: '#ef4444',
                pointBorderColor: '#fff', pointBorderWidth: 2, pointHoverBackgroundColor: '#dc2626',
                pointHoverBorderColor: '#fff'
            }]
        },
        options: getChartOptions('')
    });
}

function updateChart(chartType, period, buttonEl) {
    if (buttonEl && buttonEl.parentElement) {
        const buttons = buttonEl.parentElement.querySelectorAll('.chart-btn');
        buttons.forEach(btn => btn.classList.remove('active'));
        buttonEl.classList.add('active');
    }

    let chart, suffix, isPercent = false;
    if (chartType === 'revenue') {
        chart = revenueChart;
        suffix = '₱';
    } else if (chartType === 'occupancy') {
        chart = occupancyChart;
        suffix = '%';
        isPercent = true;
    } else { // payment
        chart = paymentChart;
        suffix = '';
    }

    if (!chart) return;

    const newData = getChartData(chartType, period);

    chart.data.labels = newData.labels;
    chart.data.datasets[0].data = newData.data;
    if (chartType === 'occupancy') {
        chart.data.datasets[0].fill = !newData.allZero;
    }
    chart.options = getChartOptions(suffix, isPercent);
    chart.update();
}

window.updateAllCharts = function() {
    try {
        if (!revenueChart || !occupancyChart || !paymentChart) return;
        const revenuePeriod = document.querySelector('.chart-card:nth-child(1) .chart-btn.active').textContent.toLowerCase();
        updateChart('revenue', revenuePeriod, null);
    
        const occupancyPeriod = document.querySelector('.chart-card:nth-child(2) .chart-btn.active').textContent.toLowerCase();
        updateChart('occupancy', occupancyPeriod, null);
    
        const paymentPeriod = document.querySelector('.chart-card:nth-child(3) .chart-btn.active').textContent.toLowerCase();
        updateChart('payment', paymentPeriod, null);
    } catch(e) {
        // Handle cases where the elements might not be on the page
        console.error("Could not update all charts.", e);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.chart-btn[onclick]').forEach(btn => {
        const onclickAttr = btn.getAttribute('onclick');
        const matches = onclickAttr.match(/updateChart\(['"]([^'"]+)['"], ['"]([^'"]+)['"]\)/);
        if(matches) {
            const chartType = matches[1];
            const period = matches[2];
            btn.removeAttribute('onclick');
            btn.addEventListener('click', (e) => updateChart(chartType, period, e.currentTarget));
        }
    });
    
    // Defer chart initialization to ensure all data scripts have loaded
    if (document.readyState === 'loading') {
        window.addEventListener('load', initCharts);
    } else {
        initCharts();
    }
});
