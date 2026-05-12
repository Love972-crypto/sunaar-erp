import { Link } from 'react-router-dom';
import { BrandMark } from '../components/Brand.jsx';

export const Unauthorized = () => (
    <div className="stage">
        <div className="auth-center">
            <div className="auth-card glass rise d1">
                <header className="auth-head">
                    <BrandMark sub="Reports" />
                    <div className="step" style={{ marginTop: 18 }}>Access denied</div>
                    <h1 className="title">No permission</h1>
                    <p className="sub">Aapke role ke paas is page ki permission nahi hai.</p>
                </header>

                <Link to="/dashboard" className="btn btn-primary" style={{ width: '100%' }}>
                    Back to dashboard
                </Link>
            </div>
        </div>
    </div>
);

export default Unauthorized;
