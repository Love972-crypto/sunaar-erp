import { verifyToken } from '../utils/jwt.js';

export const requireAuth = (req, res, next) => {
    const header = req.headers.authorization || '';
    const token  = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: 'Authorization token required.' });

    try {
        req.user = verifyToken(token);
        next();
    } catch {
        return res.status(401).json({ message: 'Invalid or expired token.' });
    }
};

// requireRole('super_admin', 'admin')  →  allows only those roles
export const requireRole = (...allowed) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Unauthenticated.' });
    if (!allowed.includes(req.user.role))
        return res.status(403).json({ message: 'You do not have permission to access this resource.' });
    next();
};
