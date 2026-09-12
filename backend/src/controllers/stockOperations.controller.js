import { getStockOperationsSummary } from '../services/stockOperations.service.js';

export const stockOperationsSummary = async (req, res) => {
    try {
        const date = req.query.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
        res.json(await getStockOperationsSummary({ date, actor: req.user }));
    } catch (error) {
        console.error('Stock movement summary failed:', error.message);
        res.status(error.status || 500).json({ message: error.status === 400 ? error.message : 'Could not load stock movement summary.' });
    }
};
