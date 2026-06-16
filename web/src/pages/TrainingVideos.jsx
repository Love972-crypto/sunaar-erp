/* Training Videos — short how-to videos for staff, watchable in-app after
 * login. Hosted on Google Drive and embedded (keeps the repo + app lean —
 * no large MP4s bundled). To publish another video: upload to Drive, set its
 * sharing to "Anyone with the link can view", and add its file id below. */
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { IconPlay } from '../components/ui/Icons.jsx';

// Google Drive file ids (sharing must be "Anyone with the link – Viewer").
const VIDEOS = [
    {
        id: '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1',
        tag: 'CRM',
        title: 'Birthday & Anniversary Celebrations',
        desc: 'Clear your backlog, wish customers and upload a photo — and see how it grows your score.',
    },
    {
        id: '1OzZzigKAEV3mN-po__6NksFGCWy7xLSg',
        tag: 'CRM',
        title: 'Add a Customer Reference',
        desc: 'How to log a walk-in customer reference, step by step — from login to save.',
    },
];

const embedUrl = (id) => `https://drive.google.com/file/d/${id}/preview`;
const openUrl = (id) => `https://drive.google.com/file/d/${id}/view`;

export default function TrainingVideos() {
    usePageHeaderSet({
        label: 'Help',
        title: 'Training Videos',
        tag: 'Short how-to guides — watch any time.',
    });

    return (
        <div className="page">
            <div style={{ maxWidth: 1280, margin: '0 auto', padding: '4px 0 32px' }}>
                <div style={{
                    display: 'grid', gap: 26,
                    gridTemplateColumns: 'repeat(auto-fit, minmax(440px, 1fr))',
                }}>
                    {VIDEOS.map((v) => (
                        <article key={v.id} style={{
                            background: '#fff', border: '1px solid rgba(99,102,241,0.16)', borderRadius: 18,
                            overflow: 'hidden', boxShadow: '0 12px 32px rgba(20,20,60,0.07)',
                        }}>
                            <iframe
                                src={embedUrl(v.id)}
                                title={v.title}
                                allow="autoplay; encrypted-media; fullscreen"
                                allowFullScreen
                                loading="lazy"
                                style={{ width: '100%', aspectRatio: '16 / 9', border: 0, display: 'block', background: '#0b1020' }}
                            />
                            <div style={{ padding: '16px 22px 20px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
                                    <span style={{
                                        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px',
                                        borderRadius: 999, background: 'rgba(99,102,241,0.12)', color: '#4f46e5',
                                        fontSize: 12, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase',
                                    }}>
                                        <IconPlay size={11} /> {v.tag}
                                    </span>
                                    <a href={openUrl(v.id)} target="_blank" rel="noopener noreferrer"
                                       style={{ fontSize: 13, fontWeight: 600, color: '#4f46e5', textDecoration: 'none' }}>
                                        Open in Drive ↗
                                    </a>
                                </div>
                                <h3 style={{ margin: '0 0 5px', fontWeight: 600, fontSize: 21, color: '#15182b', letterSpacing: 0.2 }}>
                                    {v.title}
                                </h3>
                                <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: '#5b6478' }}>
                                    {v.desc}
                                </p>
                            </div>
                        </article>
                    ))}
                </div>
            </div>
        </div>
    );
}
