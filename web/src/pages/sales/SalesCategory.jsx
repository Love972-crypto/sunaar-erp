import { useParams } from 'react-router-dom';
import { IconRing, IconGem, IconCircle, IconBox, IconLayers } from '../../components/ui/Icons.jsx';

const META = {
    'gold-plain': { label: 'Gold Plain Sales', icon: IconRing,
        desc: 'Plain gold ornament sales — chains, bangles, kadas, plain rings.' },
    'diamond':    { label: 'Diamond Sales',    icon: IconGem,
        desc: 'Diamond-set jewellery sales across branches.' },
    'pjws':       { label: 'PJWS Sales',       icon: IconCircle,
        desc: 'Precious Jewel With Stone — coloured-stone fine jewellery sales.' },
    'other':      { label: 'Other Sales',      icon: IconBox,
        desc: 'Sales of items not classified under the three main buckets.' },
};

export const SalesCategory = () => {
    const { cat } = useParams();
    const meta = META[cat] || { label: cat, icon: IconLayers, desc: '' };
    const Icon = meta.icon;

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label"><Icon size={11}/> &nbsp;Sales - {meta.label}</div>
                <h1 className="name">{meta.label}</h1>
                <p className="tag">{meta.desc}</p>
            </section>

            <section className="rise d2 panel" style={{ marginBottom: 18 }}>
                <div className="panel-head">
                    <h3>Coming soon</h3>
                    <p>
                        Category-level sales dashboards will be wired here — RSO performance,
                        branch comparison, top products, aging at sale, monthly trend, and
                        Excel download.
                    </p>
                </div>
            </section>
        </div>
    );
};

export default SalesCategory;
