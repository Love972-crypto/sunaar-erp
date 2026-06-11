import { DataTable } from '../ui/DataTable.jsx';
import { AppState } from './AppState.jsx';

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
            <AppState
                status="error"
                title="Unable to load records"
                hint={typeof error === 'string' ? error : 'Please try again.'}
                onRetry={onRetry}
                retryLabel={retryLabel}
                className={['app-table-state', className].filter(Boolean).join(' ')}
                data-min-rows={minRows}
            />
        );
    }

    return <DataTable {...tableProps} />;
};

export default AppDataTable;
