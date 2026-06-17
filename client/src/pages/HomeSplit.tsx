import { ChatPage } from './ChatPage';
import { ExplorePane } from './ExplorePane';

// Two-pane home: the conversational assistant on the left, and a filterable
// facility directory + 3D map on the right. Stacks on small screens.
export function HomeSplit() {
  return (
    <div className="flex flex-col lg:flex-row gap-4 flex-1 min-h-0">
      <div className="lg:w-[40%] min-h-0 flex flex-col">
        <ChatPage />
      </div>
      <div className="lg:w-[60%] min-h-0 flex flex-col border-t lg:border-t-0 lg:border-l pt-4 lg:pt-0 lg:pl-4">
        <ExplorePane />
      </div>
    </div>
  );
}
