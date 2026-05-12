import { Link } from 'react-router-dom';
import { BrandMark } from '../components/Brand.jsx';
import { IconShield, IconHome } from '../components/ui/Icons.jsx';

export const Unauthorized = () => (
    <div className="stage">
        <div className="auth-center">
            <div className="auth-card glass rise d1">
                <header className="auth-head">
                    <BrandMark />
                    <div className="step">Access denied</div>
                    <h1 className="title"><IconShield size={18}/> No permission</h1>
                    <p className="sub">Your role does not have permission to access this page.</p>
                </header>

                <Link to="/dashboard" className="btn btn-primary" style={{ width: '100%' }}>
                    <IconHome size={14}/> Back to dashboard
                </Link>
            </div>
        </div>
    </div>
);

export default Unauthorized;
