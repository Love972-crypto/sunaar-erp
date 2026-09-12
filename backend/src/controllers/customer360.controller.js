import { customerOverview, customerBills, customerBillItems, customerBillPayments } from '../services/customer360.service.js';

const fail = (res, error) => res.status(error.status || 500).json({
    message: error.status && error.status < 500 ? error.message : 'Customer details could not be loaded. Try again.',
});

export const overview = async (req, res) => {
    try {
        const data = await customerOverview({ user: req.user, uniqueCustomerId: req.params.uniqueCustomerId });
        if (!data) return res.status(404).json({ message: 'Customer not found.' });
        return res.json(data);
    } catch (error) { return fail(res, error); }
};

export const bills = async (req, res) => {
    try {
        return res.json(await customerBills({
            user: req.user,
            uniqueCustomerId: req.query.customerId,
            page: req.query.page,
        }));
    } catch (error) { return fail(res, error); }
};

export const billItems = async (req, res) => {
    try {
        return res.json(await customerBillItems({
            user: req.user,
            uniqueCustomerId: req.query.customerId,
            uniqueBillId: req.query.billId,
            page: req.query.page,
        }));
    } catch (error) { return fail(res, error); }
};

export const billPayments = async (req, res) => {
    try {
        return res.json(await customerBillPayments({
            user: req.user,
            uniqueCustomerId: req.query.customerId,
            uniqueBillId: req.query.billId,
            page: req.query.page,
        }));
    } catch (error) { return fail(res, error); }
};
