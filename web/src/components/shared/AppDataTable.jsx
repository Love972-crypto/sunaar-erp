import { DataTable } from '../ui/DataTable.jsx';
import { AppButton } from './AppButton.jsx';

export const AppDataTable = ({
    error,
    onRetry,
    retryLabel = 'Retry',
    minRows = 5,
    className = '',
    ...tableProps
}) => {
    if (error) {
        return (
            <section className={['app-table-state', className].filter(Boolean).join(' ')} data-min-rows={minRows}>
                <div>
                    <h3>Unable to load records</h3>
                    <p>{typeof error === 'string' ? error : 'Please try again.'}</p>
                </div>
                {onRetry && <AppButton variant="secondary" size="sm" onClick={onRetry}>{retryLabel}</AppButton>}
            </section>
        );
    }

    return <DataTable {...tableProps} />;
};

export default AppDataTable;
