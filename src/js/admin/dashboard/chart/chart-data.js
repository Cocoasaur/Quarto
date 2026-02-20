/* ============================================
   QUARTO - DYNAMIC Chart Data Processor
   ============================================ */

function getChartData(dataType, period) {
    if (!window.dashboardData) {
        // Return empty data if stats haven't loaded yet
        return { labels: [], data: [] };
    }

    switch (dataType) {
        case 'revenue':
            return getRevenueData(period, window.dashboardData.payments);
        case 'occupancy':
            return getOccupancyData(period, window.dashboardData.tenants, window.dashboardData.rooms.length);
        case 'payment':
            // This can be customized, for now it shows count of payments
            return getPaymentCountData(period, window.dashboardData.payments);
        default:
            return { labels: [], data: [] };
    }
}

function getRevenueData(period, payments) {
    const now = new Date();
    let labels, data;

    if (period === 'year') {
        labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        data = Array(12).fill(0);
        payments.forEach(p => {
            const paymentDate = new Date(p.paidOn);
            if (paymentDate.getFullYear() === now.getFullYear()) {
                const month = paymentDate.getMonth();
                data[month] += parseFloat(p.amount || 0);
            }
        });
    } else if (period === 'month') {
        const weeksInMonth = getWeeksInMonth(now.getFullYear(), now.getMonth());
        labels = weeksInMonth.map((_, i) => `W${i + 1}`);
        data = Array(weeksInMonth.length).fill(0);
        
        payments.forEach(p => {
            const paymentDate = new Date(p.paidOn);
            if (paymentDate.getFullYear() === now.getFullYear() && paymentDate.getMonth() === now.getMonth()) {
                const weekIndex = Math.floor((paymentDate.getDate() - 1) / 7);
                if(data[weekIndex] !== undefined) data[weekIndex] += parseFloat(p.amount || 0);
            }
        });

    } else { // week
        labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        data = Array(7).fill(0);
        const today = now.getDay();
        const startOfWeek = new Date(now);
        startOfWeek.setDate(now.getDate() - today);
        startOfWeek.setHours(0, 0, 0, 0);

        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(startOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);
        
        payments.forEach(p => {
            const paymentDate = new Date(p.paidOn);
            if (paymentDate >= startOfWeek && paymentDate <= endOfWeek) {
                data[paymentDate.getDay()] += parseFloat(p.amount || 0);
            }
        });
    }

    return { labels, data };
}


function getOccupancyData(period, tenants, totalRooms) {
    const now = new Date();
    let labels, data;

    if (period === 'year') {
        labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        data = Array(12).fill(0);
        if (totalRooms > 0) {
            for(let i=0; i < 12; i++){
                if(i > now.getMonth() && now.getFullYear() === new Date().getFullYear()) continue; // Don't project future
                const endOfMonth = new Date(now.getFullYear(), i + 1, 0);
                let monthlyActiveTenants = 0;
                tenants.forEach(t => {
                    const checkin = new Date(t.checkin);
                    const leaseEnd = t.leaseEnd ? new Date(t.leaseEnd) : null;
                    if(t.status === 'Active' && checkin <= endOfMonth && (!leaseEnd || leaseEnd >= endOfMonth) ){
                        monthlyActiveTenants++;
                    }
                });
                data[i] = (monthlyActiveTenants / totalRooms) * 100;
            }
        }
    } else if (period === 'month') {
        const weeksInMonth = getWeeksInMonth(now.getFullYear(), now.getMonth());
        labels = weeksInMonth.map((_, i) => `W${i + 1}`);
        data = Array(weeksInMonth.length).fill(0);
        if (totalRooms > 0) {
            weeksInMonth.forEach((week, weekIndex) => {
                let activeCount = 0;
                tenants.forEach(t => {
                    const checkin = new Date(t.checkin);
                    const leaseEnd = t.leaseEnd ? new Date(t.leaseEnd) : null;
                    if(t.status === 'Active' && checkin <= week.end && (!leaseEnd || leaseEnd >= week.start) ){
                        activeCount++;
                    }
                });
                data[weekIndex] = (activeCount / totalRooms) * 100;
            });
        }
    } else { // week
        labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        data = Array(7).fill(0);
        if (totalRooms > 0) {
            for(let i=0; i<7; i++){
                const day = new Date();
                day.setDate(now.getDate() - now.getDay() + i);
                day.setHours(23, 59, 59, 999);
                
                let occupiedCount = 0;
                tenants.forEach(t => {
                    const checkin = new Date(t.checkin);
                    const leaseEnd = t.leaseEnd ? new Date(t.leaseEnd) : null;
                    if(t.status === 'Active' && checkin <= day && (!leaseEnd || leaseEnd >= day)){
                         occupiedCount++;
                    }
                });
                data[i] = (occupiedCount / totalRooms) * 100;
            }
        }
    }
    
    const finalData = data.map(d => Math.min(d, 100));
    const allZero = finalData.every(item => item === 0);
    return { labels, data: finalData, allZero };
}

function getPaymentCountData(period, payments) {
    const revenueData = getRevenueData(period, payments); // It has the same structure
    const countData = { ...revenueData, data: revenueData.data.map(val => val > 0 ? 1 : 0) }; // just count if payment exists
    
    // A more accurate count
    const now = new Date();
    let labels, data;

    if (period === 'year') {
        labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        data = Array(12).fill(0);
        payments.forEach(p => {
            const paymentDate = new Date(p.paidOn);
            if (paymentDate.getFullYear() === now.getFullYear()) {
                data[paymentDate.getMonth()]++;
            }
        });
    } else if (period === 'month') {
        const weeksInMonth = getWeeksInMonth(now.getFullYear(), now.getMonth());
        labels = weeksInMonth.map((_, i) => `W${i + 1}`);
        data = Array(weeksInMonth.length).fill(0);
        payments.forEach(p => {
            const paymentDate = new Date(p.paidOn);
            if (paymentDate.getFullYear() === now.getFullYear() && paymentDate.getMonth() === now.getMonth()) {
                const weekIndex = Math.floor((paymentDate.getDate() - 1) / 7);
                if(data[weekIndex] !== undefined) data[weekIndex]++;
            }
        });
    } else { // week
        labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        data = Array(7).fill(0);
        const today = now.getDay();
        const startOfWeek = new Date(now);
        startOfWeek.setDate(now.getDate() - today);
        startOfWeek.setHours(0, 0, 0, 0);

        const endOfWeek = new Date(startOfWeek);
        endOfWeek.setDate(startOfWeek.getDate() + 6);
        endOfWeek.setHours(23, 59, 59, 999);

        payments.forEach(p => {
            const paymentDate = new Date(p.paidOn);
            if (paymentDate >= startOfWeek && paymentDate <= endOfWeek) {
                data[paymentDate.getDay()]++;
            }
        });
    }
    return { labels, data };
}


// Helper
function getWeeksInMonth(year, month) {
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const numDays = lastDay.getDate();
    let day = 1;
    const weeks = [];
    while(day <= numDays){
        const weekStart = new Date(year, month, day);
        const weekEndDay = Math.min(day + 6, numDays);
        const weekEnd = new Date(year, month, weekEndDay);
        weeks.push({start: weekStart, end: weekEnd});
        day += 7;
    }
    return weeks;
}